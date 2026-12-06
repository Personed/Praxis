//! REV-004 Kiri RuntimeManager reverse-RPC boundary.
//!
//! The durable state machine lives in `modus-kiri-runtime`; this module exposes
//! the Praxis-internal preparation contract to the sidecar over authenticated
//! loopback reverse-RPC. It deliberately does not expose raw mutation replay.

use modus_kiri_runtime::adapters::{CommandExecutor, SystemCommandExecutor};
use modus_kiri_runtime::orchestrator::{
    acquire_and_install, artifact_for_platform, pinned_kiri_version, pinned_matrix_version,
    record_failure,
};
use modus_kiri_runtime::readiness::prepare_engine_and_verify;
use modus_kiri_runtime::recovery::{ReconciliationReport, reconcile_interrupted_operation};
use modus_kiri_runtime::{EnsureReadyRequest, KiriRuntimeStore, RuntimeOperation};
use modus_reverse_rpc::{ReverseRpcError, ReverseRpcHandler, ReverseRpcServer};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// Single-flight acquisition worker owned by the Rust host. The reverse-RPC
/// request only admits durable intent; actual external mutation happens here.
pub struct KiriRuntimePreparationRunner {
    store: Arc<KiriRuntimeStore>,
    cache_dir: PathBuf,
    executor: Arc<dyn CommandExecutor>,
    active_installations: Arc<Mutex<HashSet<String>>>,
    cancellation_tokens: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    autostart: bool,
}

fn host_platform_token() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

struct ActiveInstallationGuard {
    active_installations: Arc<Mutex<HashSet<String>>>,
    cancellation_tokens: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    installation_id: String,
    operation_id: String,
}

impl Drop for ActiveInstallationGuard {
    fn drop(&mut self) {
        self.active_installations
            .lock()
            .expect("worker mutex poisoned")
            .remove(&self.installation_id);
        self.cancellation_tokens
            .lock()
            .expect("worker mutex poisoned")
            .remove(&self.operation_id);
    }
}

impl KiriRuntimePreparationRunner {
    pub fn production(store: Arc<KiriRuntimeStore>, cache_dir: PathBuf) -> Self {
        Self {
            store,
            cache_dir,
            executor: Arc::new(SystemCommandExecutor),
            active_installations: Arc::new(Mutex::new(HashSet::new())),
            cancellation_tokens: Arc::new(Mutex::new(HashMap::new())),
            autostart: true,
        }
    }

    #[cfg(test)]
    pub fn passive(store: Arc<KiriRuntimeStore>) -> Self {
        Self {
            store,
            cache_dir: std::env::temp_dir(),
            executor: Arc::new(SystemCommandExecutor),
            active_installations: Arc::new(Mutex::new(HashSet::new())),
            cancellation_tokens: Arc::new(Mutex::new(HashMap::new())),
            autostart: false,
        }
    }

    #[cfg(test)]
    pub fn test_with_executor(
        store: Arc<KiriRuntimeStore>,
        cache_dir: PathBuf,
        executor: Arc<dyn CommandExecutor>,
    ) -> Self {
        Self {
            store,
            cache_dir,
            executor,
            active_installations: Arc::new(Mutex::new(HashSet::new())),
            cancellation_tokens: Arc::new(Mutex::new(HashMap::new())),
            autostart: true,
        }
    }

    pub fn store(&self) -> &Arc<KiriRuntimeStore> {
        &self.store
    }

    pub fn reconcile_operation(
        &self,
        operation: &RuntimeOperation,
    ) -> Result<ReconciliationReport, modus_kiri_runtime::RuntimeManagerError> {
        let host_platform = host_platform_token();
        if operation.platform != host_platform {
            return Err(modus_kiri_runtime::RuntimeManagerError {
                code: "PRX_ENV_UNSUPPORTED_PLATFORM",
                message: format!(
                    "requested platform {} does not match host {host_platform}",
                    operation.platform
                ),
            });
        }
        let artifact = artifact_for_platform(&host_platform)?;
        reconcile_interrupted_operation(
            &self.store,
            operation,
            &artifact,
            &self.cache_dir,
            self.executor.as_ref(),
        )
    }

    pub fn cancel_operation(&self, operation_id: &str) {
        if let Some(token) = self
            .cancellation_tokens
            .lock()
            .expect("worker mutex poisoned")
            .get(operation_id)
        {
            token.store(true, Ordering::SeqCst);
        }
    }

    /// Starts or resumes acquisition once per installation. Retry chooses the
    /// durable checkpoint; reconciliation must clear uncertainty before this
    /// worker may dispatch further external mutation.
    pub fn spawn_preparation(&self, operation: &RuntimeOperation) -> bool {
        if !self.autostart
            || operation.state != "preparing"
            || !matches!(
                operation.stage.as_str(),
                "detect" | "preflight" | "download" | "verify" | "install" | "configure_os_engine"
            )
        {
            return false;
        }
        if self
            .store
            .unresolved_mutation_intents(&operation.operation_id)
            .is_ok_and(|intents| intents.iter().any(|intent| intent.uncertain))
        {
            return false;
        }
        let installation_id = operation.installation_id.clone();
        if !self
            .active_installations
            .lock()
            .expect("worker mutex poisoned")
            .insert(installation_id.clone())
        {
            return false;
        }
        let store = Arc::clone(&self.store);
        let cache_dir = self.cache_dir.clone();
        let executor = Arc::clone(&self.executor);
        let operation_id = operation.operation_id.clone();
        let cancellation = Arc::new(AtomicBool::new(false));
        self.cancellation_tokens
            .lock()
            .expect("worker mutex poisoned")
            .insert(operation_id.clone(), Arc::clone(&cancellation));
        let active_installations = Arc::clone(&self.active_installations);
        let cancellation_tokens = Arc::clone(&self.cancellation_tokens);
        let operation_id_for_guard = operation_id.clone();
        let spawned = std::thread::Builder::new()
            .name(format!("kiri-runtime-{installation_id}"))
            .spawn(move || {
                let _guard = ActiveInstallationGuard {
                    active_installations,
                    cancellation_tokens,
                    installation_id,
                    operation_id: operation_id_for_guard,
                };
                let operation = match store.get_operation(&operation_id) {
                    Ok(Some(operation)) => operation,
                    _ => {
                        return;
                    }
                };
                let host_platform = host_platform_token();
                let selection = if operation.platform == host_platform {
                    artifact_for_platform(&host_platform)
                } else {
                    Err(modus_kiri_runtime::RuntimeManagerError {
                        code: "PRX_ENV_UNSUPPORTED_PLATFORM",
                        message: format!(
                            "requested platform {} does not match host {host_platform}",
                            operation.platform
                        ),
                    })
                };
                match selection.and_then(|artifact| {
                    Ok((artifact, pinned_matrix_version()?, pinned_kiri_version()?))
                }) {
                    Ok((artifact, matrix_version, kiri_version)) => {
                        if let Err(error) = store.select_manifest(
                            &operation_id,
                            &matrix_version,
                            &kiri_version,
                            &artifact.sha256,
                            &artifact.package,
                        ) {
                            let _ = record_failure(&store, &operation_id, "detect", error);
                        } else if cancellation.load(Ordering::SeqCst) {
                            let _ = store.confirm_cancellation(&operation_id);
                        } else {
                            let acquisition_outcome = if operation.stage == "configure_os_engine" {
                                Ok(modus_kiri_runtime::orchestrator::AcquisitionOutcome::Installed)
                            } else {
                                acquire_and_install(
                                    &store,
                                    &operation,
                                    &artifact,
                                    &cache_dir,
                                    executor.as_ref(),
                                    Some(cancellation.as_ref()),
                                )
                            };
                            match acquisition_outcome {
                                Ok(modus_kiri_runtime::orchestrator::AcquisitionOutcome::Installed) => {
                                    if cancellation.load(Ordering::SeqCst) {
                                        let _ = store.confirm_cancellation(&operation_id);
                                    } else if let Ok(Some(acquired)) = store.get_operation(&operation_id) {
                                        if let Err(error) = prepare_engine_and_verify(
                                            &store,
                                            &acquired,
                                            &cache_dir.join("rev003-evidence"),
                                            executor.as_ref(),
                                            Some(cancellation.as_ref()),
                                        ) {
                                            let stage = store
                                                .get_operation(&operation_id)
                                                .ok()
                                                .flatten()
                                                .map(|current| current.stage)
                                                .unwrap_or_else(|| acquired.stage.clone());
                                            if cancellation.load(Ordering::SeqCst) {
                                                let _ = store.confirm_cancellation(&operation_id);
                                            } else {
                                                let _ = record_failure(
                                                    &store,
                                                    &operation_id,
                                                    &stage,
                                                    error,
                                                );
                                            }
                                        }
                                    }
                                }
                                Ok(modus_kiri_runtime::orchestrator::AcquisitionOutcome::RebootRequired) => {}
                                Err(_) => {}
                            }
                        }
                    }
                    Err(error) => {
                        let _ = record_failure(&store, &operation_id, "detect", error);
                    }
                }
            });
        if spawned.is_err() {
            self.active_installations
                .lock()
                .expect("worker mutex poisoned")
                .remove(&operation.installation_id);
            self.cancellation_tokens
                .lock()
                .expect("worker mutex poisoned")
                .remove(&operation.operation_id);
            return false;
        }
        true
    }
}

impl Drop for KiriRuntimePreparationRunner {
    fn drop(&mut self) {
        self.active_installations
            .lock()
            .expect("worker mutex poisoned")
            .clear();
        self.cancellation_tokens
            .lock()
            .expect("worker mutex poisoned")
            .clear();
    }
}

fn invalid_params(error: serde_json::Error) -> ReverseRpcError {
    ReverseRpcError::named(
        "InvalidParams",
        format!("invalid Kiri runtime params: {error}"),
    )
}

fn store_error(error: modus_kiri_runtime::RuntimeManagerError) -> ReverseRpcError {
    ReverseRpcError::named(error.code, error.message)
}

fn required_string<'a>(params: &'a Value, key: &str) -> Result<&'a str, ReverseRpcError> {
    params
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| ReverseRpcError::named("InvalidParams", format!("missing non-empty {key}")))
}

fn operation_payload(
    operation: Option<modus_kiri_runtime::RuntimeOperation>,
) -> Result<Value, ReverseRpcError> {
    serde_json::to_value(operation)
        .map_err(|error| ReverseRpcError::named("Serialization", error.to_string()))
}

pub fn handle_kiri_runtime_operation(
    runner: &KiriRuntimePreparationRunner,
    operation: &str,
    params: Value,
) -> Result<Value, ReverseRpcError> {
    let store = runner.store().as_ref();
    match operation {
        "ensureReady" => {
            let mut params = params;
            for key in ["artifactVersion", "artifactDigest", "manifestSelected"] {
                if params
                    .get(key)
                    .and_then(Value::as_str)
                    .is_some_and(|value| !value.is_empty())
                {
                    return Err(ReverseRpcError::named(
                        "InvalidParams",
                        format!("{key} is RuntimeManager provenance, not consumer input"),
                    ));
                }
                params[key] = Value::String(String::new());
            }
            let request: EnsureReadyRequest =
                serde_json::from_value(params).map_err(invalid_params)?;
            let operation = store.ensure_ready(&request).map_err(store_error)?;
            runner.spawn_preparation(&operation);
            serde_json::to_value(operation)
                .map_err(|error| ReverseRpcError::named("Serialization", error.to_string()))
        }
        "getOperation" => operation_payload(
            store
                .get_operation(required_string(&params, "operationId")?)
                .map_err(store_error)?,
        ),
        "readEvents" => {
            let operation_id = required_string(&params, "operationId")?;
            let after_sequence = params
                .get("afterSequence")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            serde_json::to_value(
                store
                    .read_events(operation_id, after_sequence)
                    .map_err(store_error)?,
            )
            .map_err(|error| ReverseRpcError::named("Serialization", error.to_string()))
        }
        "cancelConsumer" => {
            let outcome = store
                .cancel_consumer(required_string(&params, "consumerId")?)
                .map_err(store_error)?;
            if outcome["stopSharedInstallation"] == Value::Bool(true) {
                if let Some(operation_id) = outcome["operationId"].as_str() {
                    runner.cancel_operation(operation_id);
                }
            }
            Ok(outcome)
        }
        "retry" => {
            let operation_id = required_string(&params, "operationId")?;
            if let Some(operation) = store.get_operation(operation_id).map_err(store_error)? {
                if operation.state == "outcome_unknown"
                    || !store
                        .unresolved_mutation_intents(operation_id)
                        .map_err(store_error)?
                        .is_empty()
                {
                    runner
                        .reconcile_operation(&operation)
                        .map_err(store_error)?;
                }
            }
            if let Some(current) = store.get_operation(operation_id).map_err(store_error)? {
                if current.state == "preparing" {
                    runner.spawn_preparation(&current);
                    return serde_json::to_value(current).map_err(|error| {
                        ReverseRpcError::named("Serialization", error.to_string())
                    });
                }
            }
            let operation = store.retry(operation_id).map_err(store_error)?;
            runner.spawn_preparation(&operation);
            serde_json::to_value(operation)
                .map_err(|error| ReverseRpcError::named("Serialization", error.to_string()))
        }
        "exportDiagnostics" => {
            let operation_id = required_string(&params, "operationId")?;
            let directory = required_string(&params, "directory")?;
            let path = store
                .export_diagnostics(operation_id, PathBuf::from(directory))
                .map_err(store_error)?;
            Ok(json!({ "path": path, "externalSharing": false }))
        }
        other => Err(ReverseRpcError::named(
            "UnknownOperation",
            format!("unknown Kiri runtime operation: {other}"),
        )),
    }
}

fn database_path() -> PathBuf {
    crate::plugins::ui_language::user_data_dir().join("kiri-runtime.sqlite")
}

pub fn kiri_runtime_reverse_rpc_handler() -> std::io::Result<ReverseRpcHandler> {
    let store = Arc::new(
        KiriRuntimeStore::open(database_path())
            .map_err(|error| std::io::Error::other(error.to_string()))?,
    );
    let _ = store.mark_unresolved_mutations_uncertain();
    let cache_dir = crate::plugins::ui_language::user_data_dir().join("kiri-artifacts");
    let runner = KiriRuntimePreparationRunner::production(store, cache_dir);
    Ok(Arc::new(move |operation, params, _cancellation| {
        handle_kiri_runtime_operation(&runner, operation, params)
    }))
}

pub fn start_kiri_runtime_reverse_rpc(
    token: impl Into<String>,
) -> std::io::Result<ReverseRpcServer> {
    ReverseRpcServer::start(
        std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, 0)),
        token,
        kiri_runtime_reverse_rpc_handler()?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(request_id: &str, consumer_id: &str) -> Value {
        json!({
          "requestId": request_id,
          "consumerId": consumer_id,
          "installationId": "installation-test",
          "compatibleProfileKey": "linux-x64/reviewer-profile-v1",
          "platform": "linux-x64",
          "ownership": "managed"
        })
    }

    #[test]
    fn reverse_boundary_preserves_idempotency_and_events() {
        let store = Arc::new(KiriRuntimeStore::open_in_memory().unwrap());
        let runner = KiriRuntimePreparationRunner::passive(store);
        let first = handle_kiri_runtime_operation(
            &runner,
            "ensureReady",
            params("request-1", "consumer-a"),
        )
        .unwrap();
        let replay = handle_kiri_runtime_operation(
            &runner,
            "ensureReady",
            params("request-1", "consumer-a"),
        )
        .unwrap();
        assert_eq!(first["operationId"], replay["operationId"]);
        let events = handle_kiri_runtime_operation(
            &runner,
            "readEvents",
            json!({"operationId": first["operationId"].as_str().unwrap(), "afterSequence": 0}),
        )
        .unwrap();
        assert_eq!(events.as_array().unwrap().len(), 1);
    }

    #[test]
    fn reverse_boundary_rejects_unknown_operation() {
        let store = Arc::new(KiriRuntimeStore::open_in_memory().unwrap());
        let runner = KiriRuntimePreparationRunner::passive(store);
        let error =
            handle_kiri_runtime_operation(&runner, "replayMutation", json!({})).unwrap_err();
        assert_eq!(error.name.as_deref(), Some("UnknownOperation"));
    }

    #[test]
    fn worker_is_single_flight_and_persists_verify_failure() {
        use modus_kiri_runtime::adapters::CommandOutcome;
        use std::sync::Condvar;
        use std::time::{Duration, Instant};

        struct ControlledExecutor {
            state: Arc<(Mutex<(bool, bool)>, Condvar)>,
        }
        impl CommandExecutor for ControlledExecutor {
            fn execute(
                &self,
                _program: &std::path::Path,
                args: &[String],
                _timeout: Duration,
                _cancellation: Option<&AtomicBool>,
            ) -> Result<CommandOutcome, String> {
                if let Some(index) = args.iter().position(|arg| arg == "--output") {
                    std::fs::write(&args[index + 1], b"not-the-pinned-artifact")
                        .map_err(|error| error.to_string())?;
                }
                let (lock, condition) = &*self.state;
                let mut state = lock.lock().unwrap();
                state.0 = true;
                condition.notify_all();
                while !state.1 {
                    state = condition.wait(state).unwrap();
                }
                Ok(CommandOutcome {
                    exit_code: Some(0),
                    stdout: String::new(),
                    stderr: String::new(),
                    timed_out: false,
                    cancelled: false,
                    kill_uncertain: false,
                })
            }
        }

        let store = Arc::new(KiriRuntimeStore::open_in_memory().unwrap());
        let state = Arc::new((Mutex::new((false, false)), Condvar::new()));
        let cache_dir = std::env::temp_dir().join(format!(
            "kiri-worker-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let runner = KiriRuntimePreparationRunner::test_with_executor(
            Arc::clone(&store),
            cache_dir,
            Arc::new(ControlledExecutor {
                state: Arc::clone(&state),
            }),
        );
        let host_platform = host_platform_token();
        let request: EnsureReadyRequest = serde_json::from_value(json!({
          "requestId":"request-worker", "consumerId":"consumer-worker", "installationId":"installation-worker",
          "compatibleProfileKey":format!("{host_platform}/reviewer-profile-v1"), "platform":host_platform,
"ownership":"managed"
        }))
        .unwrap();
        let operation = store.ensure_ready(&request).unwrap();
        assert!(runner.spawn_preparation(&operation));

        let (lock, condition) = &*state;
        let mut controlled = lock.lock().unwrap();
        while !controlled.0 {
            let (next, timeout) = condition
                .wait_timeout(controlled, Duration::from_secs(2))
                .unwrap();
            controlled = next;
            assert!(
                !timeout.timed_out(),
                "worker did not reach controlled download executor"
            );
        }
        assert!(
            !runner.spawn_preparation(&operation),
            "same installation must not spawn a parallel worker"
        );
        controlled.1 = true;
        condition.notify_all();
        drop(controlled);

        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let current = store
                .get_operation(&operation.operation_id)
                .unwrap()
                .unwrap();
            if current.state == "failed" {
                assert_eq!(current.stage, "verify");
                break;
            }
            assert!(Instant::now() < deadline, "worker did not finish");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn cancelling_in_flight_download_interrupts_process_but_remains_outcome_unknown() {
        use modus_kiri_runtime::adapters::CommandOutcome;
        use std::time::{Duration, Instant};

        struct CancellingExecutor {
            started: Arc<AtomicBool>,
        }
        impl CommandExecutor for CancellingExecutor {
            fn execute(
                &self,
                _program: &std::path::Path,
                _args: &[String],
                _timeout: Duration,
                cancellation: Option<&AtomicBool>,
            ) -> Result<CommandOutcome, String> {
                self.started.store(true, Ordering::SeqCst);
                let deadline = Instant::now() + Duration::from_secs(5);
                loop {
                    if cancellation.is_some_and(|token| token.load(Ordering::SeqCst)) {
                        return Ok(CommandOutcome {
                            exit_code: None,
                            stdout: String::new(),
                            stderr: String::new(),
                            timed_out: false,
                            cancelled: true,
                            kill_uncertain: false,
                        });
                    }
                    assert!(Instant::now() < deadline, "cancellation was not propagated");
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
        }

        let store = Arc::new(KiriRuntimeStore::open_in_memory().unwrap());
        let cache_dir = std::env::temp_dir().join(format!(
            "kiri-cancel-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let started = Arc::new(AtomicBool::new(false));
        let runner = KiriRuntimePreparationRunner::test_with_executor(
            Arc::clone(&store),
            cache_dir,
            Arc::new(CancellingExecutor {
                started: Arc::clone(&started),
            }),
        );
        let host_platform = host_platform_token();
        let request: EnsureReadyRequest = serde_json::from_value(json!({
          "requestId":"request-cancel-worker", "consumerId":"consumer-cancel-worker", "installationId":"installation-cancel-worker",
          "compatibleProfileKey":format!("{host_platform}/reviewer-profile-v1"), "platform":host_platform,
"ownership":"managed"
        }))
        .unwrap();
        let operation = handle_kiri_runtime_operation(
            &runner,
            "ensureReady",
            serde_json::to_value(request).unwrap(),
        )
        .unwrap();
        let operation_id = operation["operationId"].as_str().unwrap().to_string();
        let start_deadline = Instant::now() + Duration::from_secs(2);
        while !started.load(Ordering::SeqCst) {
            assert!(
                Instant::now() < start_deadline,
                "worker did not start download"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        let outcome = handle_kiri_runtime_operation(
            &runner,
            "cancelConsumer",
            json!({"consumerId":"consumer-cancel-worker"}),
        )
        .unwrap();
        assert_eq!(outcome["stopSharedInstallation"], true);

        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let current = store.get_operation(&operation_id).unwrap().unwrap();
            if current.state == "outcome_unknown" {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "cancelled in-flight mutation did not become outcome_unknown; state {}",
                current.state
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(store.retry(&operation_id).is_err());
    }

    #[test]
    fn retry_reconciles_interrupted_download_and_resumes_worker_once() {
        use modus_kiri_runtime::adapters::CommandOutcome;
        use std::time::{Duration, Instant};

        struct RetryExecutor {
            commands: Arc<Mutex<Vec<String>>>,
        }
        impl CommandExecutor for RetryExecutor {
            fn execute(
                &self,
                program: &std::path::Path,
                args: &[String],
                _timeout: Duration,
                _cancellation: Option<&AtomicBool>,
            ) -> Result<CommandOutcome, String> {
                let joined = format!("{} {}", program.display(), args.join(" "));
                self.commands.lock().unwrap().push(joined);
                if let Some(index) = args.iter().position(|arg| arg == "--output") {
                    std::fs::write(&args[index + 1], b"resumed-but-not-pinned")
                        .map_err(|error| error.to_string())?;
                }
                let exit_code =
                    if program.file_name().and_then(|name| name.to_str()) == Some("pgrep") {
                        Some(1)
                    } else {
                        Some(0)
                    };
                Ok(CommandOutcome {
                    exit_code,
                    stdout: String::new(),
                    stderr: String::new(),
                    timed_out: false,
                    cancelled: false,
                    kill_uncertain: false,
                })
            }
        }

        let store = Arc::new(KiriRuntimeStore::open_in_memory().unwrap());
        let cache_dir = std::env::temp_dir().join(format!(
            "kiri-retry-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&cache_dir).unwrap();
        let commands = Arc::new(Mutex::new(Vec::new()));
        let runner = KiriRuntimePreparationRunner::test_with_executor(
            Arc::clone(&store),
            cache_dir.clone(),
            Arc::new(RetryExecutor {
                commands: Arc::clone(&commands),
            }),
        );
        let host_platform = host_platform_token();
        let request: EnsureReadyRequest = serde_json::from_value(json!({
          "requestId":"request-retry-worker", "consumerId":"consumer-retry-worker", "installationId":"installation-retry-worker",
          "compatibleProfileKey":format!("{host_platform}/reviewer-profile-v1"), "platform":host_platform,
"ownership":"managed"
        }))
        .unwrap();
        let operation = store.ensure_ready(&request).unwrap();
        store
            .advance_stage(&operation.operation_id, "detect", "preflight")
            .unwrap();
        store
            .advance_stage(&operation.operation_id, "preflight", "download")
            .unwrap();
        let intent = store
            .begin_mutation(&operation.operation_id, "download", "download_artifact")
            .unwrap();
        store.mark_mutation_uncertain(&intent.intent_id).unwrap();
        let artifact = artifact_for_platform(&host_platform).unwrap();
        std::fs::write(cache_dir.join(&artifact.package), b"partial").unwrap();

        let retried = handle_kiri_runtime_operation(
            &runner,
            "retry",
            json!({"operationId": operation.operation_id}),
        )
        .unwrap();
        assert_eq!(retried["state"], "preparing");
        assert_eq!(retried["stage"], "download");

        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let invocations = commands.lock().unwrap().join("\n");
            if invocations.contains("curl") {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "retry did not resume download worker; commands: {invocations}"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
