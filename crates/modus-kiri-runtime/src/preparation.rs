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
    }
}

#[cfg(test)]
mod tests {
    use super::{host_platform_token, platform_matches_host};

    #[test]
    fn normalizes_consumer_and_host_platform_spellings() {
        assert!(platform_matches_host("linux-x64", "linux-x86_64"));
        assert!(platform_matches_host("linux-x86_64", "linux-x64"));
        assert!(platform_matches_host("macos-arm64", "macos-aarch64"));
        assert!(!platform_matches_host("linux-x64", "windows-x86_64"));
        assert!(!host_platform_token().is_empty());
    }
}
