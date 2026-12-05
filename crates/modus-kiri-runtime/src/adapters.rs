//! Operating-system adapters for REV-004 acquisition and installation.
//!
//! Every externally visible mutation goes through the persistent intent journal
//! before dispatch. Process timeout/kill ambiguity is represented as
//! `outcome_unknown`; it is never converted into an automatic replay.

use crate::{KiriRuntimeStore, RuntimeManagerError};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandOutcome {
    pub exit_code: Option<i32>,
    pub stderr: String,
    pub timed_out: bool,
    pub kill_uncertain: bool,
}

pub trait CommandExecutor {
    fn execute(
        &self,
        program: &Path,
        args: &[String],
        timeout: Duration,
    ) -> Result<CommandOutcome, String>;
}

#[derive(Debug, Default)]
pub struct SystemCommandExecutor;

impl CommandExecutor for SystemCommandExecutor {
    fn execute(
        &self,
        program: &Path,
        args: &[String],
        timeout: Duration,
    ) -> Result<CommandOutcome, String> {
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| error.to_string())?;
        let deadline = Instant::now() + timeout;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => {
                    let output = child
                        .wait_with_output()
                        .map_err(|error| error.to_string())?;
                    return Ok(CommandOutcome {
                        exit_code: output.status.code(),
                        stderr: String::from_utf8_lossy(&output.stderr).trim().to_string(),
                        timed_out: false,
                        kill_uncertain: false,
                    });
                }
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(25))
                }
                Ok(None) => {
                    let kill_uncertain = child.kill().and_then(|_| child.wait()).is_err();
                    return Ok(CommandOutcome {
                        exit_code: None,
                        stderr: String::new(),
                        timed_out: true,
                        kill_uncertain,
                    });
                }
                Err(error) => return Err(error.to_string()),
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallOutcome {
    Installed,
    RebootRequired,
}

fn error(code: &'static str, message: impl Into<String>) -> RuntimeManagerError {
    RuntimeManagerError {
        code,
        message: message.into(),
    }
}

fn curl_program() -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(root) = std::env::var_os("SystemRoot") {
            let curl = PathBuf::from(root).join("System32").join("curl.exe");
            if curl.is_file() {
                return curl;
            }
        }
    }
    PathBuf::from("curl")
}

/// Downloads through the pinned HTTPS URL with resume support, enforces the
/// transfer bound, then verifies the complete artifact digest before anything
/// may execute it. The download mutation is journaled before curl is spawned.
pub fn download_verified_artifact(
    store: &KiriRuntimeStore,
    operation_id: &str,
    url: &str,
    expected_sha256: &str,
    destination: &Path,
    max_bytes: u64,
    executor: &dyn CommandExecutor,
) -> Result<PathBuf, RuntimeManagerError> {
    if !url.starts_with("https://") {
        return Err(error("PRX_ENV_DOWNLOAD_URL", "artifact URL must use HTTPS"));
    }
    if expected_sha256.len() != 64 || !expected_sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(error(
            "PRX_ENV_INTEGRITY_FAILED",
            "expected artifact digest must be lowercase/hex SHA-256",
        ));
    }
    let download_intent = store.begin_mutation(operation_id, "download", "download_artifact")?;
    let args = vec![
        "--fail".into(),
        "--location".into(),
        "--silent".into(),
        "--show-error".into(),
        "--proto".into(),
        "=https".into(),
        "--proto-redir".into(),
        "=https".into(),
        "--max-time".into(),
        "900".into(),
        "--max-filesize".into(),
        max_bytes.to_string(),
        "--continue-at".into(),
        "-".into(),
        "--output".into(),
        destination.to_string_lossy().to_string(),
        url.into(),
    ];
    let outcome = executor.execute(&curl_program(), &args, Duration::from_secs(920));
    match outcome {
        Ok(result) if result.timed_out && result.kill_uncertain => {
            store.mark_mutation_uncertain(&download_intent.intent_id)?;
            return Err(error(
                "PRX_ENV_INSTALL_TIMEOUT",
                "download timed out and process termination could not be confirmed",
            ));
        }
        Ok(result) if result.timed_out => {
            store.complete_mutation(&download_intent.intent_id)?;
            return Err(error(
                "PRX_ENV_INSTALL_TIMEOUT",
                "download exceeded the confirmed process timeout",
            ));
        }
        Ok(result) if result.exit_code != Some(0) => {
            store.complete_mutation(&download_intent.intent_id)?;
            return Err(error(
                "PRX_ENV_DOWNLOAD_HTTP",
                format!(
                    "artifact download failed with exit {:?}: {}",
                    result.exit_code, result.stderr
                ),
            ));
        }
        Ok(_) => store.complete_mutation(&download_intent.intent_id)?,
        Err(spawn_error) => {
            // Failure before dispatch is an observed non-application, not uncertainty.
            store.complete_mutation(&download_intent.intent_id)?;
            return Err(error(
                "PRX_ENV_DOWNLOAD_HTTP",
                format!("could not start verified artifact download: {spawn_error}"),
            ));
        }
    }

    let verify_intent = store.begin_mutation(operation_id, "verify", "verify_artifact")?;
    let verification = verify_downloaded_file(destination, expected_sha256, max_bytes);
    store.complete_mutation(&verify_intent.intent_id)?;
    if let Err(message) = verification {
        let _ = std::fs::remove_file(destination);
        return Err(error("PRX_ENV_INTEGRITY_FAILED", message));
    }
    Ok(destination.to_path_buf())
}

fn verify_downloaded_file(
    path: &Path,
    expected_sha256: &str,
    max_bytes: u64,
) -> Result<(), String> {
    let metadata = std::fs::metadata(path)
        .map_err(|error| format!("downloaded artifact is not readable: {error}"))?;
    if metadata.len() == 0 {
        return Err("downloaded artifact is empty".into());
    }
    if metadata.len() > max_bytes {
        return Err(format!("downloaded artifact exceeds {} bytes", max_bytes));
    }
    let bytes = std::fs::read(path)
        .map_err(|error| format!("downloaded artifact is not readable: {error}"))?;
    let digest = format!("{:x}", Sha256::digest(&bytes));
    if digest != expected_sha256.to_ascii_lowercase() {
        return Err("downloaded artifact digest does not match the pinned SHA-256".into());
    }
    Ok(())
}

/// Windows MSI installation adapted from the Persona mechanism. Exit 3010 is
/// represented distinctly as reboot-required instead of success or failure.
#[cfg(windows)]
pub fn install_windows_msi(
    store: &KiriRuntimeStore,
    operation_id: &str,
    installer: &Path,
    executor: &dyn CommandExecutor,
) -> Result<InstallOutcome, RuntimeManagerError> {
    let intent = store.begin_mutation(operation_id, "install", "install_package")?;
    let root = std::env::var_os("SystemRoot")
        .ok_or_else(|| error("PRX_ENV_UNSUPPORTED_PLATFORM", "SystemRoot is unavailable"))?;
    let msiexec = PathBuf::from(root).join("System32").join("msiexec.exe");
    let args = vec![
        "/i".into(),
        installer.to_string_lossy().to_string(),
        "/qn".into(),
        "/norestart".into(),
    ];
    let result = executor
        .execute(&msiexec, &args, Duration::from_secs(30 * 60))
        .map_err(|spawn| {
            let _ = store.complete_mutation(&intent.intent_id);
            error(
                "PRX_ENV_PERMISSION_REQUIRED",
                format!("could not start MSI installation: {spawn}"),
            )
        })?;
    if result.timed_out && result.kill_uncertain {
        store.mark_mutation_uncertain(&intent.intent_id)?;
        return Err(error(
            "PRX_ENV_INSTALL_TIMEOUT",
            "MSI installation timed out and process termination could not be confirmed",
        ));
    }
    if result.timed_out {
        store.complete_mutation(&intent.intent_id)?;
        return Err(error(
            "PRX_ENV_INSTALL_TIMEOUT",
            "MSI installation exceeded the confirmed timeout",
        ));
    }
    store.complete_mutation(&intent.intent_id)?;
    match result.exit_code {
        Some(0) => Ok(InstallOutcome::Installed),
        Some(3010) => Ok(InstallOutcome::RebootRequired),
        code => Err(error(
            "PRX_ENV_PERMISSION_REQUIRED",
            format!(
                "MSI installation exited with code {:?}: {}",
                code, result.stderr
            ),
        )),
    }
}

#[cfg(not(windows))]
pub fn install_windows_msi(
    _store: &KiriRuntimeStore,
    _operation_id: &str,
    _installer: &Path,
    _executor: &dyn CommandExecutor,
) -> Result<InstallOutcome, RuntimeManagerError> {
    Err(error(
        "PRX_ENV_UNSUPPORTED_PLATFORM",
        "MSI installation is only supported on Windows",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct FakeExecutor {
        outcome: CommandOutcome,
        args: Mutex<Vec<String>>,
    }

    impl CommandExecutor for FakeExecutor {
        fn execute(
            &self,
            _program: &Path,
            args: &[String],
            _timeout: Duration,
        ) -> Result<CommandOutcome, String> {
            *self.args.lock().unwrap() = args.to_vec();
            Ok(self.outcome.clone())
        }
    }

    fn operation(store: &KiriRuntimeStore) -> String {
        let request = crate::EnsureReadyRequest {
            request_id: "request".into(),
            consumer_id: "consumer".into(),
            installation_id: "installation".into(),
            compatible_profile_key: "linux-x64/profile".into(),
            platform: "linux-x64".into(),
            artifact_version: "1".into(),
            artifact_digest: "digest".into(),
            manifest_selected: "manifest".into(),
            ownership: "managed".into(),
        };
        store.ensure_ready(&request).unwrap().operation_id
    }

    #[test]
    fn download_mutation_is_journaled_before_dispatch_and_verifies_digest() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation_id = operation(&store);
        let path = std::env::temp_dir().join(format!("kiri-download-{}", uuid::Uuid::new_v4()));
        let executor = FakeExecutor {
            outcome: CommandOutcome {
                exit_code: Some(0),
                stderr: String::new(),
                timed_out: false,
                kill_uncertain: false,
            },
            args: Mutex::new(Vec::new()),
        };
        std::fs::write(&path, b"artifact").unwrap();
        // The fake executor does not create the file at dispatch time, so create it
        // before verification; this test pins protocol and digest behavior, not curl.
        let digest = format!("{:x}", Sha256::digest(b"artifact"));
        let result = download_verified_artifact(
            &store,
            &operation_id,
            "https://example.invalid/kiri",
            &digest,
            &path,
            1024,
            &executor,
        )
        .unwrap();
        assert_eq!(result, path);
        let args = executor.args.lock().unwrap();
        assert!(args.contains(&"--continue-at".to_string()));
        assert!(args.contains(&"=https".to_string()));
        let _ = std::fs::remove_file(result);
    }

    #[test]
    fn uncertain_process_shutdown_marks_outcome_unknown_and_blocks_retry() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation_id = operation(&store);
        let path = std::env::temp_dir().join(format!("kiri-download-{}", uuid::Uuid::new_v4()));
        let executor = FakeExecutor {
            outcome: CommandOutcome {
                exit_code: None,
                stderr: String::new(),
                timed_out: true,
                kill_uncertain: true,
            },
            args: Mutex::new(Vec::new()),
        };
        let digest = "0".repeat(64);
        let error = download_verified_artifact(
            &store,
            &operation_id,
            "https://example.invalid/kiri",
            &digest,
            &path,
            1024,
            &executor,
        )
        .unwrap_err();
        assert_eq!(error.code, "PRX_ENV_INSTALL_TIMEOUT");
        assert_eq!(
            store.get_operation(&operation_id).unwrap().unwrap().state,
            "outcome_unknown"
        );
        assert!(store.retry(&operation_id).is_err());
    }
}
