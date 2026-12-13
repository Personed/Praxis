//! Shared single-flight preparation worker for the REV-004 RuntimeManager.
//!
//! The reverse-RPC boundary admits durable intent; this worker is the productive
//! owner of acquisition, installation and capability verification mutations.

use crate::adapters::{CommandExecutor, SystemCommandExecutor};
use crate::orchestrator::{
    acquire_and_install, artifact_for_platform, pinned_kiri_version, pinned_matrix_version,
    record_failure,
};
use crate::readiness::prepare_engine_and_verify;
use crate::recovery::{reconcile_interrupted_operation, ReconciliationReport};
use crate::{KiriRuntimeStore, RuntimeOperation};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbePreparationStall {
    pub control_id: String,
    pub installation_id: String,
    pub compatible_profile_key: String,
    pub stall_ms: u64,
    /// Probe-only terminal mode: instead of a bounded stall that lets
    /// preparation continue, the worker terminally fails the operation after
    /// journaling the induction — never performing external mutation. This is
    /// the adjudicated terminal-stall/falha surface (probe-only, honestly
    /// separate from the preparation_stall non-terminal control):
    /// it never touches the productive 60-minute client wait, and what the
    /// control measures is the consumer's real fail-closed behavior when
    /// preparation never reaches readiness.
    /// Internal plumbing only: the control surfaces (Tauri reverse-RPC
    /// boundary and the TypeScript contract schema) reject
    /// `terminal_fail_before_acquire` fail-closed — Backend adjudication
    /// ruled a fast terminal failure measures a different object than the
    /// `preparation_stall` control, and no honestly-named control uses it.
    /// The flag remains inside the worker because the non-terminal stall and
    /// the terminal path share the same journaled induction code, and the
    /// static timeout/stall verification covers that shared path; it is
    /// unreachable from any external surface.
    pub terminal_failure: bool,
}

impl ProbePreparationStall {
    fn validate_identity(
        control_id: &str,
        installation_id: &str,
        compatible_profile_key: &str,
    ) -> Result<(), crate::RuntimeManagerError> {
        if control_id.trim().is_empty()
            || installation_id.trim().is_empty()
            || compatible_profile_key.trim().is_empty()
        {
            return Err(crate::RuntimeManagerError::conflict(
                "probe preparation control requires control, installation and profile identity",
            ));
        }
        Ok(())
    }

    pub fn new(
        control_id: &str,
        installation_id: &str,
        compatible_profile_key: &str,
        stall_ms: u64,
    ) -> Result<Self, crate::RuntimeManagerError> {
        Self::validate_identity(control_id, installation_id, compatible_profile_key)?;
        if !(1..=120_000).contains(&stall_ms) {
            return Err(crate::RuntimeManagerError::conflict(
                "probe preparation stall requires a bounded 1..120000ms duration",
            ));
        }
        Ok(Self {
            control_id: control_id.to_string(),
            installation_id: installation_id.to_string(),
            compatible_profile_key: compatible_profile_key.to_string(),
            stall_ms,
            terminal_failure: false,
        })
    }

    pub fn new_terminal_failure(
        control_id: &str,
        installation_id: &str,
        compatible_profile_key: &str,
    ) -> Result<Self, crate::RuntimeManagerError> {
        Self::validate_identity(control_id, installation_id, compatible_profile_key)?;
        Ok(Self {
            control_id: control_id.to_string(),
            installation_id: installation_id.to_string(),
            compatible_profile_key: compatible_profile_key.to_string(),
            stall_ms: 0,
            terminal_failure: true,
        })
    }
}

/// Single-flight acquisition worker owned by the Rust host. The reverse-RPC
/// request only admits durable intent; actual external mutation happens here.
pub struct KiriRuntimePreparationRunner {
    store: Arc<KiriRuntimeStore>,
    cache_dir: PathBuf,
    executor: Arc<dyn CommandExecutor>,
    active_installations: Arc<Mutex<HashSet<String>>>,
    cancellation_tokens: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    probe_preparation_stalls: Arc<Mutex<HashMap<String, ProbePreparationStall>>>,
    autostart: bool,
}

pub fn host_platform_token() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

fn normalized_platform_token(platform: &str) -> String {
    let normalized = platform.trim().to_ascii_lowercase();
    let Some((os, arch)) = normalized
        .rsplit_once('-')
        .or_else(|| normalized.split_once('_'))
    else {
        return normalized;
    };
    let os = if os == "darwin" { "macos" } else { os };
    let arch = match arch {
        "x64" | "amd64" => "x86_64",
        "arm64" => "aarch64",
        other => other,
    };
    format!("{os}-{arch}")
}

fn platform_matches_host(requested: &str, host: &str) -> bool {
    normalized_platform_token(requested) == normalized_platform_token(host)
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
            probe_preparation_stalls: Arc::new(Mutex::new(HashMap::new())),
            autostart: true,
        }
    }

    #[doc(hidden)]
    pub fn passive(store: Arc<KiriRuntimeStore>) -> Self {
        Self {
            store,
            cache_dir: std::env::temp_dir(),
            executor: Arc::new(SystemCommandExecutor),
            active_installations: Arc::new(Mutex::new(HashSet::new())),
            cancellation_tokens: Arc::new(Mutex::new(HashMap::new())),
            probe_preparation_stalls: Arc::new(Mutex::new(HashMap::new())),
            autostart: false,
        }
    }

    #[doc(hidden)]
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
            probe_preparation_stalls: Arc::new(Mutex::new(HashMap::new())),
            autostart: true,
        }
    }

    pub fn store(&self) -> &Arc<KiriRuntimeStore> {
        &self.store
    }

    pub fn reconcile_operation(
        &self,
        operation: &RuntimeOperation,
    ) -> Result<ReconciliationReport, crate::RuntimeManagerError> {
        let host_platform = host_platform_token();
        if !platform_matches_host(&operation.platform, &host_platform) {
            return Err(crate::RuntimeManagerError {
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

    pub fn configure_probe_preparation_stall(
        &self,
        stall: ProbePreparationStall,
    ) -> Result<serde_json::Value, crate::RuntimeManagerError> {
        let key = format!("{}:{}", stall.installation_id, stall.compatible_profile_key);
        self.probe_preparation_stalls
            .lock()
            .expect("worker mutex poisoned")
            .insert(key, stall.clone());
        Ok(serde_json::json!({
            "mode": if stall.terminal_failure { "terminal_fail_before_acquire" } else { "stall_before_acquire" },
            "controlId": stall.control_id,
            "installationId": stall.installation_id,
            "compatibleProfileKey": stall.compatible_profile_key,
            "stallMs": stall.stall_ms,
            "oneShot": true,
        }))
    }

    pub fn clear_probe_preparation_stall(
        &self,
        installation_id: &str,
        compatible_profile_key: &str,
    ) -> serde_json::Value {
        let key = format!("{installation_id}:{compatible_profile_key}");
        let removed = self
            .probe_preparation_stalls
            .lock()
            .expect("worker mutex poisoned")
            .remove(&key)
            .is_some();
        serde_json::json!({
            "mode": "clear",
            "installationId": installation_id,
            "compatibleProfileKey": compatible_profile_key,
            "removed": removed,
        })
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
        let probe_preparation_stalls = Arc::clone(&self.probe_preparation_stalls);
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
                let stall_key = format!(
                    "{}:{}",
                    operation.installation_id, operation.compatible_profile_key
                );
                let probe_stall = probe_preparation_stalls
                    .lock()
                    .expect("worker mutex poisoned")
                    .remove(&stall_key);
                if let Some(stall) = probe_stall {
                    let stall_ms = stall.stall_ms;
                    let terminal_failure = stall.terminal_failure;
                    if let Err(error) = store.record_preparation_stall(
                        &operation_id,
                        &stall.control_id,
                        stall_ms,
                        terminal_failure,
                    ) {
                        let _ = record_failure(&store, &operation_id, "detect", error);
                        return;
                    }
                    if terminal_failure {
                        // Probe-only terminal mode: no external mutation is
                        // ever performed; the operation fails terminally so the
                        // consumer's productive fail-closed path is what gets
                        // measured. This is never a shortened productive wait.
                        let _ = record_failure(
                            &store,
                            &operation_id,
                            "detect",
                            crate::RuntimeManagerError::conflict(
                                "probe-induced terminal preparation failure (terminal_fail_before_acquire); no external mutation performed",
                            ),
                        );
                        return;
                    }
                    let started = Instant::now();
                    let duration = Duration::from_millis(stall_ms);
                    while started.elapsed() < duration && !cancellation.load(Ordering::SeqCst) {
                        let remaining = duration.saturating_sub(started.elapsed());
                        std::thread::sleep(remaining.min(Duration::from_millis(25)));
                    }
                    if cancellation.load(Ordering::SeqCst) {
                        let _ = store.confirm_cancellation(&operation_id);
                        return;
                    }
                }
                let host_platform = host_platform_token();
                let selection = if platform_matches_host(&operation.platform, &host_platform) {
                    artifact_for_platform(&host_platform)
                } else {
                    Err(crate::RuntimeManagerError {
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
                                Ok(crate::orchestrator::AcquisitionOutcome::Installed)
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
                                Ok(crate::orchestrator::AcquisitionOutcome::Installed) => {
                                    if cancellation.load(Ordering::SeqCst) {
                                        let _ = store.confirm_cancellation(&operation_id);
                                    } else if let Ok(Some(acquired)) =
                                        store.get_operation(&operation_id)
                                    {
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
                                Ok(crate::orchestrator::AcquisitionOutcome::RebootRequired) => {}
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
        self.probe_preparation_stalls
            .lock()
            .expect("worker mutex poisoned")
            .clear();
    }
}

#[cfg(test)]
mod tests {
    use super::{
        host_platform_token, platform_matches_host, KiriRuntimePreparationRunner,
        ProbePreparationStall,
    };
    use crate::adapters::{CommandExecutor, CommandOutcome};
    use crate::{EnsureReadyRequest, KiriRuntimeStore};
    use std::path::Path;
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    struct RecordingExecutor {
        first_call: Mutex<Option<Instant>>,
    }

    impl CommandExecutor for RecordingExecutor {
        fn execute(
            &self,
            _program: &Path,
            args: &[String],
            _timeout: Duration,
            _cancellation: Option<&AtomicBool>,
        ) -> Result<CommandOutcome, String> {
            let mut first = self.first_call.lock().unwrap();
            if first.is_none() {
                *first = Some(Instant::now());
            }
            if let Some(index) = args.iter().position(|arg| arg == "--output") {
                std::fs::write(&args[index + 1], b"probe-not-the-pinned-artifact")
                    .map_err(|error| error.to_string())?;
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

    #[test]
    fn normalizes_consumer_and_host_platform_spellings() {
        assert!(platform_matches_host("linux-x64", "linux-x86_64"));
        assert!(platform_matches_host("linux-x86_64", "linux-x64"));
        assert!(platform_matches_host("macos-arm64", "macos-aarch64"));
        assert!(!platform_matches_host("linux-x64", "windows-x86_64"));
        assert!(!host_platform_token().is_empty());
    }

    #[test]
    fn probe_control_stalls_the_real_worker_once_and_journals_the_fact() {
        let store = Arc::new(KiriRuntimeStore::open_in_memory().unwrap());
        let cache_dir = std::env::temp_dir().join(format!(
            "kiri-stall-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let executor = Arc::new(RecordingExecutor {
            first_call: Mutex::new(None),
        });
        let executor_trait: Arc<dyn CommandExecutor> = executor.clone();
        let runner = KiriRuntimePreparationRunner::test_with_executor(
            Arc::clone(&store),
            cache_dir,
            executor_trait,
        );
        let host_platform = host_platform_token();
        let profile = format!("{host_platform}/reviewer-profile-v1");
        runner
            .configure_probe_preparation_stall(
                ProbePreparationStall::new("control-stall-test", "installation-stall", &profile, 100)
                    .unwrap(),
            )
            .unwrap();
        let operation = store
            .ensure_ready(&EnsureReadyRequest {
                request_id: "request-stall".into(),
                consumer_id: "consumer-stall".into(),
                installation_id: "installation-stall".into(),
                compatible_profile_key: profile,
                platform: host_platform,
                artifact_version: String::new(),
                artifact_digest: String::new(),
                manifest_selected: String::new(),
                ownership: "managed".into(),
            })
            .unwrap();

        let started = Instant::now();
        assert!(runner.spawn_preparation(&operation));
        let deadline = Instant::now() + Duration::from_secs(3);
        while executor.first_call.lock().unwrap().is_none() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        let first_call = *executor.first_call.lock().unwrap();
        assert!(first_call.is_some(), "worker never reached the real executor");
        assert!(
            first_call.unwrap().duration_since(started) >= Duration::from_millis(80),
            "probe-controlled stall did not factually delay preparation"
        );
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let events = store.read_events(&operation.operation_id, 0).unwrap();
            if events
                .iter()
                .any(|event| event["type"] == "preparation.stall_induced")
            {
                break;
            }
            assert!(Instant::now() < deadline, "stall journal event was not persisted");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn terminal_fail_mode_fails_operation_without_external_mutation() {
        let store = Arc::new(KiriRuntimeStore::open_in_memory().unwrap());
        let cache_dir = std::env::temp_dir().join(format!(
            "kiri-terminal-fail-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let executor = Arc::new(RecordingExecutor {
            first_call: Mutex::new(None),
        });
        let executor_trait: Arc<dyn CommandExecutor> = executor.clone();
        let runner = KiriRuntimePreparationRunner::test_with_executor(
            Arc::clone(&store),
            cache_dir,
            executor_trait,
        );
        let host_platform = host_platform_token();
        let profile = format!("{host_platform}/reviewer-profile-v1");
        runner
            .configure_probe_preparation_stall(
                ProbePreparationStall::new_terminal_failure(
                    "control-terminal-fail-test",
                    "installation-terminal-fail",
                    &profile,
                )
                .unwrap(),
            )
            .unwrap();
        let operation = store
            .ensure_ready(&EnsureReadyRequest {
                request_id: "request-terminal-fail".into(),
                consumer_id: "consumer-terminal-fail".into(),
                installation_id: "installation-terminal-fail".into(),
                compatible_profile_key: profile,
                platform: host_platform,
                artifact_version: String::new(),
                artifact_digest: String::new(),
                manifest_selected: String::new(),
                ownership: "managed".into(),
            })
            .unwrap();
        assert!(runner.spawn_preparation(&operation));

        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let current = store
                .get_operation(&operation.operation_id)
                .unwrap()
                .expect("operation must persist");
            if current.state == "failed" {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "terminal-failure mode did not settle the operation as failed"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        // No external mutation ever ran: the executor was never invoked.
        assert!(
            executor.first_call.lock().unwrap().is_none(),
            "terminal-failure mode performed external mutation before failing"
        );
        let events = store.read_events(&operation.operation_id, 0).unwrap();
        let stall_event = events
            .iter()
            .find(|event| event["type"] == "preparation.stall_induced")
            .expect("terminal failure must be journaled as a probe-induced stall");
        assert_eq!(stall_event["payload"]["terminalFailure"], true);
        assert_eq!(stall_event["payload"]["probeControlled"], true);
    }
}
