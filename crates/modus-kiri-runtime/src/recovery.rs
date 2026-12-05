//! REV-004 crash/interruption reconciliation.
//!
//! Reconciliation inspects concrete artifacts/processes/installation state and
//! records the observed outcome. It never replays a mutation; an unobservable
//! mutation remains outcome_unknown.

use crate::adapters::{CommandExecutor, verify_downloaded_file};
use crate::orchestrator::KiriArtifact;
use crate::readiness::rev003_evidence_resource_name;
use crate::{KiriRuntimeStore, MutationIntent, RuntimeManagerError, RuntimeOperation};
use std::path::{Path, PathBuf};
use std::time::Duration;

const MAX_ARTIFACT_BYTES: u64 = 100 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReconciliationReport {
    pub reconciled: usize,
    pub still_unknown: usize,
}

fn error(code: &'static str, message: impl Into<String>) -> RuntimeManagerError {
    RuntimeManagerError {
        code,
        message: message.into(),
    }
}

fn shell_error(text: &str) -> RuntimeManagerError {
    error("PRX_ENV_ENGINE_UNREACHABLE", text.to_string())
}

fn process_running(
    executor: &dyn CommandExecutor,
    pattern: &str,
) -> Result<bool, RuntimeManagerError> {
    #[cfg(windows)]
    {
        let escaped = pattern.replace('\'', "''");
        let script = format!(
            "$p=Get-CimInstance Win32_Process | Where-Object {{ $_.CommandLine -like '*{escaped}*' }} | Select-Object -First 1; if ($p) {{ 'running' }}"
        );
        let outcome = executor
            .execute(
                Path::new("powershell.exe"),
                &["-NoProfile".into(), "-Command".into(), script],
                Duration::from_secs(15),
                None,
            )
            .map_err(|error| shell_error(&error))?;
        return Ok(outcome.exit_code != Some(0) || outcome.stdout.contains("running"));
    }
    #[cfg(not(windows))]
    {
        let outcome = executor
            .execute(
                Path::new("pgrep"),
                &["-f".into(), pattern.into()],
                Duration::from_secs(10),
                None,
            )
            .unwrap_or_else(|_| crate::adapters::CommandOutcome {
                exit_code: None,
                stdout: String::new(),
                stderr: String::new(),
                timed_out: false,
                cancelled: false,
                kill_uncertain: false,
            });
        return Ok(match outcome.exit_code {
            Some(0) => true,
            Some(1) => false,
            _ => true,
        });
    }
}

fn artifact_path(cache_dir: &Path, artifact: &KiriArtifact) -> PathBuf {
    cache_dir.join(&artifact.package)
}

fn artifact_valid(path: &Path, expected_sha256: &str) -> bool {
    verify_downloaded_file(path, expected_sha256, MAX_ARTIFACT_BYTES).is_ok()
}

fn cli_candidate(operation: &RuntimeOperation) -> Option<PathBuf> {
    if operation.platform.starts_with("windows") {
        return std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|root| root.join("Kiri").join("bin").join("kiri.exe"))
            .filter(|path| path.is_file());
    }
    if operation.platform.starts_with("macos") || operation.platform.starts_with("darwin") {
        let path = PathBuf::from("/Applications/Kiri.app/Contents/MacOS/kiri");
        return path.is_file().then_some(path);
    }
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|directory| directory.join("kiri"))
            .find(|path| path.is_file())
    })
}

fn parse_cli_version(output: &str) -> Option<&str> {
    let line = output.lines().next()?.trim();
    let version = line.strip_prefix("kiri ")?;
    (!version.is_empty()
        && version.split('.').all(|part| {
            !part.is_empty() && part.chars().all(|character| character.is_ascii_digit())
        }))
    .then_some(version)
}

fn installed_version_observed_at(
    cli: &Path,
    expected_version: &str,
    executor: &dyn CommandExecutor,
) -> bool {
    let Ok(outcome) = executor.execute(
        cli,
        &["--version".to_string()],
        Duration::from_secs(15),
        None,
    ) else {
        return false;
    };
    outcome.exit_code == Some(0) && parse_cli_version(&outcome.stdout) == Some(expected_version)
}

fn installed_version_observed(
    operation: &RuntimeOperation,
    artifact: &KiriArtifact,
    expected_version: &str,
    executor: &dyn CommandExecutor,
) -> bool {
    let Some(cli) = cli_candidate(operation) else {
        return false;
    };
    installed_version_observed_at(&cli, expected_version, executor)
}

fn next_stage(stage: &str) -> Option<&'static str> {
    match stage {
        "download" => Some("verify"),
        "verify" => Some("install"),
        "install" => Some("configure_os_engine"),
        _ => None,
    }
}

fn rev003_container_exit(stdout: &str) -> Option<Option<bool>> {
    let (running, code) = stdout.trim().split_once('|')?;
    if running == "true" {
        return Some(None);
    }
    if running != "false" {
        return None;
    }
    code.trim()
        .parse::<i32>()
        .ok()
        .map(|exit_code| Some(exit_code == 0))
}

fn rev003_proof_observed_at(
    cli: &Path,
    resource_name: &str,
    executor: &dyn CommandExecutor,
) -> Option<bool> {
    let outcome = executor
        .execute(
            cli,
            &[
                "container".to_string(),
                "inspect".to_string(),
                "--format".to_string(),
                "{{.State.Running}}|{{.State.ExitCode}}".to_string(),
                resource_name.to_string(),
            ],
            Duration::from_secs(15),
            None,
        )
        .ok()?;
    if outcome.exit_code != Some(0) {
        return None;
    }
    rev003_container_exit(&outcome.stdout).flatten()
}

fn reconcile_one(
    store: &KiriRuntimeStore,
    operation: &RuntimeOperation,
    intent: &MutationIntent,
    artifact: &KiriArtifact,
    cache_dir: &Path,
    executor: &dyn CommandExecutor,
) -> Result<bool, RuntimeManagerError> {
    let package_path = artifact_path(cache_dir, artifact);
    let observed = match intent.mutation_kind.as_str() {
        "download_artifact" => {
            if process_running(executor, &package_path.to_string_lossy())? {
                return Ok(false);
            }
            Some(artifact_valid(&package_path, &artifact.sha256))
        }
        "verify_artifact" => Some(artifact_valid(&package_path, &artifact.sha256)),
        "install_package" => {
            if process_running(executor, &package_path.to_string_lossy())? {
                return Ok(false);
            }
            if cli_candidate(operation).is_none() {
                Some(false)
            } else if installed_version_observed(
                operation,
                artifact,
                &operation.artifact_version,
                executor,
            ) {
                Some(true)
            } else {
                return Ok(false);
            }
        }
        "run_rev003_browser_media_proof" => {
            let Some(cli) = cli_candidate(operation) else {
                return Ok(false);
            };
            rev003_proof_observed_at(&cli, &rev003_evidence_resource_name(operation), executor)
        }
        _ => None,
    };
    let Some(success) = observed else {
        return Ok(false);
    };
    store.reconcile_mutation(
        &intent.intent_id,
        if success { "success" } else { "failure" },
    )?;
    if success {
        if let Some(next) = next_stage(&intent.stage) {
            if let Ok(Some(current)) = store.get_operation(&operation.operation_id) {
                if current.state == "preparing" && current.stage == intent.stage {
                    let _ = store.advance_stage(&operation.operation_id, &intent.stage, next);
                }
            }
        }
    }
    Ok(true)
}

/// Reconciles every uncertain acquisition mutation that has a concrete probe.
/// Returns counts; unsupported/unobservable kinds remain unknown by design.
pub fn reconcile_interrupted_operation(
    store: &KiriRuntimeStore,
    operation: &RuntimeOperation,
    artifact: &KiriArtifact,
    cache_dir: &Path,
    executor: &dyn CommandExecutor,
) -> Result<ReconciliationReport, RuntimeManagerError> {
    let intents = store.unresolved_mutation_intents(&operation.operation_id)?;
    let mut report = ReconciliationReport {
        reconciled: 0,
        still_unknown: 0,
    };
    for intent in intents
        .iter()
        .filter(|intent| intent.mutation_kind != "cancel_shared_preparation")
    {
        if reconcile_one(store, operation, intent, artifact, cache_dir, executor)? {
            report.reconciled += 1;
        } else {
            report.still_unknown += 1;
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{EnsureReadyRequest, KiriRuntimeStore};
    use sha2::{Digest, Sha256};
    use std::sync::Mutex;

    struct RecoveryExecutor {
        commands: Mutex<Vec<String>>,
    }

    impl CommandExecutor for RecoveryExecutor {
        fn execute(
            &self,
            program: &Path,
            args: &[String],
            _timeout: Duration,
            _cancellation: Option<&std::sync::atomic::AtomicBool>,
        ) -> Result<crate::adapters::CommandOutcome, String> {
            let joined = format!("{} {}", program.display(), args.join(" "));
            self.commands.lock().unwrap().push(joined.clone());
            let exit_code = if program.file_name().and_then(|name| name.to_str()) == Some("pgrep") {
                Some(1)
            } else {
                Some(0)
            };
            let stdout = if program.file_name().and_then(|name| name.to_str()) == Some("kiri") {
                "kiri 0.3.0".to_string()
            } else {
                String::new()
            };
            Ok(crate::adapters::CommandOutcome {
                exit_code,
                stdout,
                stderr: String::new(),
                timed_out: false,
                cancelled: false,
                kill_uncertain: false,
            })
        }
    }

    fn artifact(bytes: &[u8]) -> KiriArtifact {
        KiriArtifact {
            platform: "linux-deb".into(),
            arch: "x86_64".into(),
            package: "kiri-test.deb".into(),
            url: "https://example.invalid/kiri-test.deb".into(),
            sha256: format!("{:x}", Sha256::digest(bytes)),
            status: "planned".into(),
        }
    }

    fn operation(store: &KiriRuntimeStore) -> RuntimeOperation {
        store
            .ensure_ready(&EnsureReadyRequest {
                request_id: format!("request-{}", uuid::Uuid::new_v4()),
                consumer_id: "consumer".into(),
                installation_id: "installation".into(),
                compatible_profile_key: "linux-x64/reviewer-profile-v1".into(),
                platform: "linux-x64".into(),
                artifact_version: "0.3.0".into(),
                artifact_digest: "pending".into(),
                manifest_selected: "pending".into(),
                ownership: "managed".into(),
            })
            .unwrap()
    }

    fn cache_dir() -> PathBuf {
        let path = std::env::temp_dir().join(format!("kiri-recovery-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn interrupted_download_with_partial_artifact_reconciles_failure_without_replay() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation(&store);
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
        let artifact = artifact(b"complete");
        let cache = cache_dir();
        std::fs::write(cache.join(&artifact.package), b"partial").unwrap();
        let executor = RecoveryExecutor {
            commands: Mutex::new(Vec::new()),
        };
        let report =
            reconcile_interrupted_operation(&store, &operation, &artifact, &cache, &executor)
                .unwrap();
        assert_eq!(report.reconciled, 1);
        let current = store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap();
        assert_eq!(current.state, "failed");
        assert_eq!(current.stage, "download");
        let retried = store.retry(&operation.operation_id).unwrap();
        assert_eq!(retried.state, "preparing");
        assert_eq!(retried.stage, "download");
    }

    #[test]
    fn interrupted_verify_with_valid_artifact_advances_without_replaying_download() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation(&store);
        for (from, to) in [
            ("detect", "preflight"),
            ("preflight", "download"),
            ("download", "verify"),
        ] {
            store
                .advance_stage(&operation.operation_id, from, to)
                .unwrap();
        }
        let intent = store
            .begin_mutation(&operation.operation_id, "verify", "verify_artifact")
            .unwrap();
        store.mark_mutation_uncertain(&intent.intent_id).unwrap();
        let artifact = artifact(b"complete");
        let cache = cache_dir();
        std::fs::write(cache.join(&artifact.package), b"complete").unwrap();
        let executor = RecoveryExecutor {
            commands: Mutex::new(Vec::new()),
        };
        let report =
            reconcile_interrupted_operation(&store, &operation, &artifact, &cache, &executor)
                .unwrap();
        assert_eq!(report.reconciled, 1);
        let current = store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap();
        assert_eq!(current.state, "preparing");
        assert_eq!(current.stage, "install");
    }

    #[test]
    #[test]
    fn cli_version_parser_accepts_only_real_exact_kiri_version_line() {
        assert_eq!(parse_cli_version("kiri 0.3.0\n"), Some("0.3.0"));
        assert_eq!(parse_cli_version("kiri 0.3.0-beta\n"), None);
        assert_eq!(parse_cli_version("prefix kiri 0.3.0\n"), None);
        assert_eq!(parse_cli_version("kiri version 0.3.0\n"), None);
    }

    #[test]
    fn install_success_requires_observed_matching_cli_version() {
        let cache = cache_dir();
        let cli = cache.join("kiri");
        std::fs::write(&cli, b"#!/bin/sh\nexit 0\n").unwrap();
        let executor = RecoveryExecutor {
            commands: Mutex::new(Vec::new()),
        };
        assert!(installed_version_observed_at(&cli, "0.3.0", &executor));
        assert!(!installed_version_observed_at(&cli, "9.9.9", &executor));
    }

    #[test]
    #[test]
    fn rev003_container_exit_parser_distinguishes_running_and_exit_codes() {
        assert_eq!(rev003_container_exit("true|0"), Some(None));
        assert_eq!(rev003_container_exit("false|0"), Some(Some(true)));
        assert_eq!(rev003_container_exit("false|1"), Some(Some(false)));
        assert_eq!(rev003_container_exit("created|0"), None);
    }

    fn reconciling_after_cancel_request_confirms_cancellation_instead_of_resuming() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation(&store);
        store
            .advance_stage(&operation.operation_id, "detect", "preflight")
            .unwrap();
        store
            .advance_stage(&operation.operation_id, "preflight", "download")
            .unwrap();
        let download = store
            .begin_mutation(&operation.operation_id, "download", "download_artifact")
            .unwrap();
        store.mark_mutation_uncertain(&download.intent_id).unwrap();
        let cancel = store
            .begin_mutation(
                &operation.operation_id,
                "download",
                "cancel_shared_preparation",
            )
            .unwrap();
        assert!(!cancel.outcome_observed);
        let artifact = artifact(b"complete");
        let cache = cache_dir();
        std::fs::write(cache.join(&artifact.package), b"complete").unwrap();
        let executor = RecoveryExecutor {
            commands: Mutex::new(Vec::new()),
        };
        reconcile_interrupted_operation(&store, &operation, &artifact, &cache, &executor).unwrap();
        let current = store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap();
        assert_eq!(current.state, "cancelled");
        assert!(store.retry(&operation.operation_id).is_ok());
    }

    fn unresolved_mutations_are_classified_uncertain_at_service_restart() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation(&store);
        let intent = store
            .begin_mutation(&operation.operation_id, "download", "download_artifact")
            .unwrap();
        assert!(!intent.uncertain);
        assert_eq!(store.mark_unresolved_mutations_uncertain().unwrap(), 1);
        let current = store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap();
        assert_eq!(current.state, "outcome_unknown");
        assert!(store.retry(&operation.operation_id).is_err());
    }
}
