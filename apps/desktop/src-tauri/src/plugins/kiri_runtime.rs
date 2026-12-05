//! REV-004 Kiri RuntimeManager reverse-RPC boundary.
//!
//! The durable state machine lives in `modus-kiri-runtime`; this module exposes
//! the Praxis-internal preparation contract to the sidecar over authenticated
//! loopback reverse-RPC. It deliberately does not expose raw mutation replay.

use modus_kiri_runtime::adapters::{CommandExecutor, SystemCommandExecutor};
use modus_kiri_runtime::readiness::prepare_engine_and_verify;
use modus_kiri_runtime::orchestrator::{
    acquire_and_install, artifact_for_platform, pinned_kiri_version, pinned_matrix_version,
    record_failure,
};
use modus_kiri_runtime::{EnsureReadyRequest, KiriRuntimeStore, RuntimeOperation};
use modus_reverse_rpc::{ReverseRpcError, ReverseRpcHandler, ReverseRpcServer};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// Single-flight acquisition worker owned by the Rust host. The reverse-RPC
/// request only admits durable intent; actual external mutation happens here.
pub struct KiriRuntimePreparationRunner {
    store: Arc<KiriRuntimeStore>,
    cache_dir: PathBuf,
    executor: Arc<dyn CommandExecutor>,
    active_installations: Arc<Mutex<HashSet<String>>>,
    autostart: bool,
}

fn host_platform_token() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

struct ActiveInstallationGuard {
    active_installations: Arc<Mutex<HashSet<String>>>,
    installation_id: String,
}

impl Drop for ActiveInstallationGuard {
    fn drop(&mut self) {
        self.active_installations
            .lock()
            .expect("worker mutex poisoned")
            .remove(&self.installation_id);
    }
}

impl KiriRuntimePreparationRunner {
    pub fn production(store: Arc<KiriRuntimeStore>, cache_dir: PathBuf) -> Self {
        Self {
            store,
            cache_dir,
            executor: Arc::new(SystemCommandExecutor),
            active_installations: Arc::new(Mutex::new(HashSet::new())),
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
            autostart: true,
        }
    }

    pub fn store(&self) -> &Arc<KiriRuntimeStore> {
        &self.store
    }

    /// Starts initial acquisition once per installation. Resume/retry from a
    /// later checkpoint is deliberately not guessed here; reconciliation lands
    /// before those paths can dispatch further external mutation.
    pub fn spawn_preparation(&self, operation: &RuntimeOperation) -> bool {
        if !self.autostart || operation.state != "preparing" || operation.stage != "detect" {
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
        let active_installations = Arc::clone(&self.active_installations);
        let spawned = std::thread::Builder::new()
            .name(format!("kiri-runtime-{installation_id}"))
            .spawn(move || {
                let _guard = ActiveInstallationGuard {
                    active_installations,
                    installation_id,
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
                        } else {
                            match acquire_and_install(
                                &store,
                                &operation,
                                &artifact,
                                &cache_dir,
                                executor.as_ref(),
                            ) {
                                Ok(modus_kiri_runtime::orchestrator::AcquisitionOutcome::Installed) => {
                                    if let Ok(Some(acquired)) = store.get_operation(&operation_id) {
                                        if let Err(error) = prepare_engine_and_verify(
                                            &store,
                                            &acquired,
                                            executor.as_ref(),
                                        ) {
                                            let stage = store
                                                .get_operation(&operation_id)
                                                .ok()
                                                .flatten()
                                                .map(|current| current.stage)
                                                .unwrap_or_else(|| acquired.stage.clone());
                                            let _ = record_failure(&store, &operation_id, &stage, error);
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
        "cancelConsumer" => store
            .cancel_consumer(required_string(&params, "consumerId")?)
            .map_err(store_error),
        "retry" => serde_json::to_value(
            store
                .retry(required_string(&params, "operationId")?)
                .map_err(store_error)?,
        )
        .map_err(|error| ReverseRpcError::named("Serialization", error.to_string())),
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
          "artifactVersion": "0.3.0",
          "artifactDigest": "digest",
          "manifestSelected": "matrix#linux-x64",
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
          "artifactVersion":"pending", "artifactDigest":"pending", "manifestSelected":"pending", "ownership":"managed"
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
}
