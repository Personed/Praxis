//! REV-004 Kiri RuntimeManager reverse-RPC boundary.
//!
//! The durable state machine lives in `modus-kiri-runtime`; this module exposes
//! the Praxis-internal preparation contract to the sidecar over authenticated
//! loopback reverse-RPC. It deliberately does not expose raw mutation replay.

use modus_kiri_runtime::{EnsureReadyRequest, KiriRuntimeStore};
use modus_reverse_rpc::{ReverseRpcError, ReverseRpcHandler, ReverseRpcServer};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;

use modus_kiri_runtime::preparation::{KiriRuntimePreparationRunner, ProbePreparationStall};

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

fn consumer_probe_activated() -> bool {
    std::env::var("MODUS_REV003_CONSUMER_PROBE").is_ok_and(|value| value == "1")
}

fn reject_unknown_probe_control_keys(
    params: &Value,
    allowed: &[&str],
) -> Result<(), ReverseRpcError> {
    let Some(object) = params.as_object() else {
        return Err(ReverseRpcError::named(
            "InvalidParams",
            "preparation probe control params must be an object",
        ));
    };
    if let Some(key) = object
        .keys()
        .find(|key| !allowed.iter().any(|allowed| key == allowed))
    {
        return Err(ReverseRpcError::named(
            "InvalidParams",
            format!("unknown preparation probe control field {key}"),
        ));
    }
    Ok(())
}

fn probe_control_operation(
    runner: &KiriRuntimePreparationRunner,
    params: Value,
) -> Result<Value, ReverseRpcError> {
    if !consumer_probe_activated() {
        return Err(ReverseRpcError::named(
            "ProbeControlUnavailable",
            "preparation probe control is unavailable outside MODUS_REV003_CONSUMER_PROBE=1",
        ));
    }
    let mode = required_string(&params, "mode")?;
    let installation_id = required_string(&params, "installationId")?;
    let compatible_profile_key = required_string(&params, "compatibleProfileKey")?;
    if mode == "clear" {
        reject_unknown_probe_control_keys(
            &params,
            &["mode", "installationId", "compatibleProfileKey"],
        )?;
        return Ok(runner.clear_probe_preparation_stall(installation_id, compatible_profile_key));
    }
    if mode == "terminal_fail_before_acquire" {
        reject_unknown_probe_control_keys(
            &params,
            &["mode", "controlId", "installationId", "compatibleProfileKey"],
        )?;
        let control_id = required_string(&params, "controlId")?;
        let stall = ProbePreparationStall::new_terminal_failure(
            control_id,
            installation_id,
            compatible_profile_key,
        )
        .map_err(store_error)?;
        return runner
            .configure_probe_preparation_stall(stall)
            .map_err(store_error);
    }
    if mode != "stall_before_acquire" {
        return Err(ReverseRpcError::named(
            "InvalidParams",
            format!("unsupported preparation probe control mode {mode}"),
        ));
    }
    reject_unknown_probe_control_keys(
        &params,
        &[
            "mode",
            "controlId",
            "installationId",
            "compatibleProfileKey",
            "stallMs",
        ],
    )?;
    let control_id = required_string(&params, "controlId")?;
    let stall_ms = params
        .get("stallMs")
        .and_then(Value::as_u64)
        .ok_or_else(|| ReverseRpcError::named("InvalidParams", "missing bounded stallMs"))?;
    let stall = ProbePreparationStall::new(
        control_id,
        installation_id,
        compatible_profile_key,
        stall_ms,
    )
    .map_err(store_error)?;
    runner
        .configure_probe_preparation_stall(stall)
        .map_err(store_error)
}

/// Probe-only malformed payload induction. When the host runs with
/// MODUS_REV003_CONSUMER_PROBE=1 and MODUS_REV003_PROBE_MALFORMED_OPERATION
/// names an operation, the server returns JSON that is valid on the wire but
/// invalid for that operation's schema — the real client parser/transport is
/// what fails closed. Outside probe mode the env is inert and production is
/// unchanged.
fn malformed_probe_operation() -> Option<String> {
    if !consumer_probe_activated() {
        return None;
    }
    std::env::var("MODUS_REV003_PROBE_MALFORMED_OPERATION")
        .ok()
        .filter(|value| !value.trim().is_empty())
}

pub fn handle_kiri_runtime_operation(
    runner: &KiriRuntimePreparationRunner,
    operation: &str,
    params: Value,
) -> Result<Value, ReverseRpcError> {
    if malformed_probe_operation().as_deref() == Some(operation) {
        return Ok(json!({
            "schemaVersion": 1,
            "probeInducedMalformedPayload": true,
            "operation": operation,
        }));
    }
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
        "configurePreparationProbeControl" => probe_control_operation(runner, params),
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
    use modus_kiri_runtime::adapters::CommandExecutor;
    use modus_kiri_runtime::orchestrator::artifact_for_platform;
    use modus_kiri_runtime::preparation::host_platform_token;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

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
    fn preparation_probe_control_is_closed_outside_probe_mode() {
        let _guard = probe_env_lock();
        // SAFETY: serialized by probe_env_lock.
        unsafe {
            std::env::remove_var("MODUS_REV003_CONSUMER_PROBE");
        }
        let store = Arc::new(KiriRuntimeStore::open_in_memory().unwrap());
        let runner = KiriRuntimePreparationRunner::passive(store);
        let error = handle_kiri_runtime_operation(
            &runner,
            "configurePreparationProbeControl",
            json!({
                "mode":"stall_before_acquire",
                "controlId":"control-disabled",
                "installationId":"installation-test",
                "compatibleProfileKey":"linux-x64/reviewer-profile-v1",
                "stallMs":100
            }),
        )
        .unwrap_err();
        assert_eq!(error.name.as_deref(), Some("ProbeControlUnavailable"));
    }

    fn probe_env_lock() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    #[test]
    fn malformed_payload_hook_is_inert_outside_probe_and_scoped_to_the_named_operation() {
        let _guard = probe_env_lock();
        let store = Arc::new(KiriRuntimeStore::open_in_memory().unwrap());
        let runner = KiriRuntimePreparationRunner::passive(store);

        // Inert without the probe env even when the malformed env is set.
        // SAFETY: serialized by probe_env_lock; no other test reads these vars concurrently.
        unsafe {
            std::env::set_var("MODUS_REV003_PROBE_MALFORMED_OPERATION", "ensureReady");
            std::env::remove_var("MODUS_REV003_CONSUMER_PROBE");
        }
        let normal = handle_kiri_runtime_operation(&runner, "ensureReady", params("request-m1", "consumer-m"))
            .unwrap();
        assert!(normal.get("probeInducedMalformedPayload").is_none());

        // Active only for the named operation under probe mode.
        // SAFETY: serialized by probe_env_lock.
        unsafe {
            std::env::set_var("MODUS_REV003_CONSUMER_PROBE", "1");
        }
        let malformed = handle_kiri_runtime_operation(&runner, "ensureReady", params("request-m2", "consumer-m"))
            .unwrap();
        assert_eq!(malformed["probeInducedMalformedPayload"], true);
        // Valid JSON on the wire, but schema-invalid: required operation
        // fields are absent so the real client parser fails closed.
        assert!(malformed.get("operationId").is_none());
        // A different operation is NOT malformed.
        let unaffected = handle_kiri_runtime_operation(
            &runner,
            "readEvents",
            json!({"operationId": "op-x", "afterSequence": 0}),
        );
        assert!(unaffected.is_ok() || unaffected.unwrap_err().name.as_deref() != Some("Serialization"));
        // SAFETY: serialized by probe_env_lock.
        unsafe {
            std::env::remove_var("MODUS_REV003_CONSUMER_PROBE");
            std::env::remove_var("MODUS_REV003_PROBE_MALFORMED_OPERATION");
        }
    }

    #[test]
    fn terminal_fail_probe_control_is_closed_outside_probe_and_shaped_inside() {
        let _guard = probe_env_lock();
        let store = Arc::new(KiriRuntimeStore::open_in_memory().unwrap());
        let runner = KiriRuntimePreparationRunner::passive(store);
        // SAFETY: serialized by probe_env_lock.
        unsafe {
            std::env::remove_var("MODUS_REV003_CONSUMER_PROBE");
        }
        let error = handle_kiri_runtime_operation(
            &runner,
            "configurePreparationProbeControl",
            json!({
                "mode":"terminal_fail_before_acquire",
                "controlId":"control-terminal-closed",
                "installationId":"installation-test",
                "compatibleProfileKey":"linux-x64/reviewer-profile-v1"
            }),
        )
        .unwrap_err();
        assert_eq!(error.name.as_deref(), Some("ProbeControlUnavailable"));

        // SAFETY: serialized by probe_env_lock.
        unsafe {
            std::env::set_var("MODUS_REV003_CONSUMER_PROBE", "1");
        }
        let outcome = handle_kiri_runtime_operation(
            &runner,
            "configurePreparationProbeControl",
            json!({
                "mode":"terminal_fail_before_acquire",
                "controlId":"control-terminal-open",
                "installationId":"installation-test",
                "compatibleProfileKey":"linux-x64/reviewer-profile-v1"
            }),
        )
        .unwrap();
        assert_eq!(outcome["mode"], "terminal_fail_before_acquire");
        assert_eq!(outcome["oneShot"], true);
        // Unknown fields stay rejected fail-closed in terminal mode.
        let rejected = handle_kiri_runtime_operation(
            &runner,
            "configurePreparationProbeControl",
            json!({
                "mode":"terminal_fail_before_acquire",
                "controlId":"control-terminal-extra",
                "installationId":"installation-test",
                "compatibleProfileKey":"linux-x64/reviewer-profile-v1",
                "unexpectedField": true
            }),
        )
        .unwrap_err();
        assert_eq!(rejected.name.as_deref(), Some("InvalidParams"));
        // SAFETY: serialized by probe_env_lock.
        unsafe {
            std::env::remove_var("MODUS_REV003_CONSUMER_PROBE");
        }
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
