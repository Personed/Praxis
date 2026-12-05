//! Operating-system adapters for REV-004 acquisition and installation.
//!
//! Every externally visible mutation goes through the persistent intent journal
//! before dispatch. Process timeout/kill ambiguity is represented as
//! `outcome_unknown`; it is never converted into an automatic replay.

use crate::{KiriRuntimeStore, RuntimeManagerError};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandOutcome {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub cancelled: bool,
    pub kill_uncertain: bool,
}

pub trait CommandExecutor: Send + Sync {
    fn execute(
        &self,
        program: &Path,
        args: &[String],
        timeout: Duration,
        cancellation: Option<&AtomicBool>,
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
        cancellation: Option<&AtomicBool>,
    ) -> Result<CommandOutcome, String> {
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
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
                        stdout: String::from_utf8_lossy(&output.stdout).trim().to_string(),
                        stderr: String::from_utf8_lossy(&output.stderr).trim().to_string(),
                        timed_out: false,
                        cancelled: false,
                        kill_uncertain: false,
                    });
                }
                Ok(None) if cancellation.is_some_and(|token| token.load(Ordering::SeqCst)) => {
                    let kill_uncertain = child.kill().and_then(|_| child.wait()).is_err();
                    return Ok(CommandOutcome {
                        exit_code: None,
                        stdout: String::new(),
                        stderr: String::new(),
                        timed_out: false,
                        cancelled: true,
                        kill_uncertain,
                    });
                }
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(25))
                }
                Ok(None) => {
                    let kill_uncertain = child.kill().and_then(|_| child.wait()).is_err();
                    return Ok(CommandOutcome {
                        exit_code: None,
                        stdout: String::new(),
                        stderr: String::new(),
                        timed_out: true,
                        cancelled: false,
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

pub(crate) fn validate_expected_sha256(expected_sha256: &str) -> Result<(), RuntimeManagerError> {
    if expected_sha256.len() != 64
        || !expected_sha256
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte.is_ascii_lowercase())
    {
        return Err(error(
            "PRX_ENV_INTEGRITY_FAILED",
            "expected artifact digest must be lowercase hex SHA-256",
        ));
    }
    Ok(())
}

/// Downloads through the pinned HTTPS URL with resume support and a transfer
/// bound. The mutation is journaled before curl is spawned; ambiguous process
/// termination becomes outcome_unknown instead of a replayable failure.
pub(crate) fn download_artifact(
    store: &KiriRuntimeStore,
    operation_id: &str,
    url: &str,
    expected_sha256: &str,
    destination: &Path,
    max_bytes: u64,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<PathBuf, RuntimeManagerError> {
    if !url.starts_with("https://") {
        return Err(error("PRX_ENV_DOWNLOAD_URL", "artifact URL must use HTTPS"));
    }
    let download_intent = store.begin_mutation(operation_id, "download", "download_artifact")?;
    if verify_downloaded_file(destination, expected_sha256, max_bytes).is_ok() {
        store.complete_mutation(&download_intent.intent_id)?;
        return Ok(destination.to_path_buf());
    }
    if destination.exists() {
        if let Err(io_error) = std::fs::remove_file(destination) {
            store.complete_mutation(&download_intent.intent_id)?;
            return Err(error(
                "PRX_ENV_ARTIFACT_INVALID",
                format!("could not remove invalid cached artifact before retry: {io_error}"),
            ));
        }
    }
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
    let outcome = executor.execute(
        &curl_program(),
        &args,
        Duration::from_secs(920),
        cancellation,
    );
    match outcome {
        Ok(result) if result.cancelled => {
            store.mark_mutation_uncertain(&download_intent.intent_id)?;
            Err(error(
                "PRX_ENV_CANCELLED",
                "download cancellation interrupted an in-flight mutation; reconcile observed artifact state before retrying",
            ))
        }
        Ok(result) if result.timed_out && result.kill_uncertain => {
            store.mark_mutation_uncertain(&download_intent.intent_id)?;
            Err(error(
                "PRX_ENV_INSTALL_TIMEOUT",
                "download timed out and process termination could not be confirmed",
            ))
        }
        Ok(result) if result.timed_out => {
            store.complete_mutation(&download_intent.intent_id)?;
            Err(error(
                "PRX_ENV_INSTALL_TIMEOUT",
                "download exceeded the confirmed process timeout",
            ))
        }
        Ok(result) if result.exit_code != Some(0) => {
            store.complete_mutation(&download_intent.intent_id)?;
            Err(error(
                "PRX_ENV_DOWNLOAD_HTTP",
                format!(
                    "artifact download failed with exit {:?}: {}",
                    result.exit_code, result.stderr
                ),
            ))
        }
        Ok(_) => {
            store.complete_mutation(&download_intent.intent_id)?;
            Ok(destination.to_path_buf())
        }
        Err(spawn_error) => {
            // Failure before dispatch is an observed non-application, not uncertainty.
            store.complete_mutation(&download_intent.intent_id)?;
            Err(error(
                "PRX_ENV_DOWNLOAD_HTTP",
                format!("could not start verified artifact download: {spawn_error}"),
            ))
        }
    }
}

/// Verifies the complete artifact digest before anything may execute it. The
/// verification intent is journaled even though verification itself does not
/// mutate the host, preserving one audit sequence across the pipeline.
pub(crate) fn verify_artifact(
    store: &KiriRuntimeStore,
    operation_id: &str,
    destination: &Path,
    expected_sha256: &str,
    max_bytes: u64,
) -> Result<(), RuntimeManagerError> {
    let verify_intent = store.begin_mutation(operation_id, "verify", "verify_artifact")?;
    let verification = verify_downloaded_file(destination, expected_sha256, max_bytes);
    store.complete_mutation(&verify_intent.intent_id)?;
    if let Err(message) = verification {
        let _ = std::fs::remove_file(destination);
        return Err(error("PRX_ENV_INTEGRITY_FAILED", message));
    }
    Ok(())
}

/// Compatibility convenience for callers that intentionally perform download
/// and verification as one acquisition step.
pub fn download_verified_artifact(
    store: &KiriRuntimeStore,
    operation_id: &str,
    url: &str,
    expected_sha256: &str,
    destination: &Path,
    max_bytes: u64,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<PathBuf, RuntimeManagerError> {
    validate_expected_sha256(expected_sha256)?;
    download_artifact(
        store,
        operation_id,
        url,
        expected_sha256,
        destination,
        max_bytes,
        executor,
        cancellation,
    )?;
    verify_artifact(store, operation_id, destination, expected_sha256, max_bytes)?;
    Ok(destination.to_path_buf())
}

pub(crate) fn verify_downloaded_file(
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
    let mut file = std::fs::File::open(path)
        .map_err(|error| format!("downloaded artifact is not readable: {error}"))?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher)
        .map_err(|error| format!("downloaded artifact is not readable: {error}"))?;
    let digest = format!("{:x}", hasher.finalize());
    if digest != expected_sha256 {
        return Err("downloaded artifact digest does not match the pinned SHA-256".into());
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinuxPackageManager {
    AptGet,
    Dnf,
    Zypper,
    Yum,
}

impl LinuxPackageManager {
    pub fn program(self) -> &'static str {
        match self {
            Self::AptGet => "apt-get",
            Self::Dnf => "dnf",
            Self::Zypper => "zypper",
            Self::Yum => "yum",
        }
    }

    fn install_args(self, package: &Path) -> Vec<String> {
        let package = package.to_string_lossy().to_string();
        match self {
            Self::AptGet => vec!["install".into(), "-y".into(), package],
            Self::Dnf => vec!["install".into(), "-y".into(), package],
            // Persona's zypper path explicitly allowed an unsigned RPM after
            // SHA-256 verification. Verification is complete before this call.
            Self::Zypper => vec![
                "--non-interactive".into(),
                "install".into(),
                "--allow-unsigned-rpm".into(),
                package,
            ],
            Self::Yum => vec!["install".into(), "-y".into(), package],
        }
    }
}

#[cfg(unix)]
fn running_as_root() -> bool {
    unsafe { libc::geteuid() == 0 }
}

#[cfg(not(unix))]
fn running_as_root() -> bool {
    false
}

/// Linux package installation adapted from Persona's apt/dnf/zypper/yum matrix.
/// Elevation uses non-interactive sudo: if the OS cannot authorize silently in
/// this scope, the operation fails as permission-required instead of opening a
/// hidden terminal prompt or mutating global engine configuration.
pub fn install_linux_package(
    store: &KiriRuntimeStore,
    operation_id: &str,
    manager: LinuxPackageManager,
    package: &Path,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<InstallOutcome, RuntimeManagerError> {
    let intent = store.begin_mutation(operation_id, "install", "install_package")?;
    let mut args = manager.install_args(package);
    let program = if running_as_root() {
        PathBuf::from(manager.program())
    } else {
        let mut sudo_args = vec!["-n".to_string(), manager.program().to_string()];
        sudo_args.append(&mut args);
        args = sudo_args;
        PathBuf::from("sudo")
    };
    let result = executor
        .execute(&program, &args, Duration::from_secs(30 * 60), cancellation)
        .map_err(|spawn| {
            let _ = store.complete_mutation(&intent.intent_id);
            error(
                "PRX_ENV_PERMISSION_REQUIRED",
                format!("could not start Linux package installation: {spawn}"),
            )
        })?;
    if result.cancelled {
        store.mark_mutation_uncertain(&intent.intent_id)?;
        return Err(error(
            "PRX_ENV_CANCELLED",
            "installation cancellation interrupted an in-flight mutation; reconcile observed system state before retrying",
        ));
    }
    if result.timed_out && result.kill_uncertain {
        store.mark_mutation_uncertain(&intent.intent_id)?;
        return Err(error(
            "PRX_ENV_INSTALL_TIMEOUT",
            "Linux package installation timed out and process termination could not be confirmed",
        ));
    }
    if result.timed_out {
        store.complete_mutation(&intent.intent_id)?;
        return Err(error(
            "PRX_ENV_INSTALL_TIMEOUT",
            "Linux package installation exceeded the confirmed timeout",
        ));
    }
    store.complete_mutation(&intent.intent_id)?;
    match result.exit_code {
        Some(0) => Ok(InstallOutcome::Installed),
        code if program == PathBuf::from("sudo") => Err(error(
            "PRX_ENV_PERMISSION_REQUIRED",
            format!(
                "non-interactive authorization or package installation failed with code {:?}: {}",
                code, result.stderr
            ),
        )),
        code => Err(error(
            "PRX_ENV_INSTALL_FAILED",
            format!(
                "Linux package installation exited with code {:?}: {}",
                code, result.stderr
            ),
        )),
    }
}

/// Windows MSI installation adapted from the Persona mechanism. Exit 3010 is
/// represented distinctly as reboot-required instead of success or failure.
#[cfg(windows)]
pub fn install_windows_msi(
    store: &KiriRuntimeStore,
    operation_id: &str,
    installer: &Path,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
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
        .execute(&msiexec, &args, Duration::from_secs(30 * 60), cancellation)
        .map_err(|spawn| {
            let _ = store.complete_mutation(&intent.intent_id);
            error(
                "PRX_ENV_PERMISSION_REQUIRED",
                format!("could not start MSI installation: {spawn}"),
            )
        })?;
    if result.cancelled {
        store.mark_mutation_uncertain(&intent.intent_id)?;
        return Err(error(
            "PRX_ENV_CANCELLED",
            "installation cancellation interrupted an in-flight mutation; reconcile observed system state before retrying",
        ));
    }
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
    _cancellation: Option<&AtomicBool>,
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
        output_content: Vec<u8>,
    }

    impl CommandExecutor for FakeExecutor {
        fn execute(
            &self,
            _program: &Path,
            args: &[String],
            _timeout: Duration,
            _cancellation: Option<&AtomicBool>,
        ) -> Result<CommandOutcome, String> {
            *self.args.lock().unwrap() = args.to_vec();
            if let Some(index) = args.iter().position(|arg| arg == "--output") {
                std::fs::write(&args[index + 1], &self.output_content)
                    .map_err(|error| error.to_string())?;
            }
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
                stdout: String::new(),
                stderr: String::new(),
                timed_out: false,
                cancelled: false,
                kill_uncertain: false,
            },
            args: Mutex::new(Vec::new()),
            output_content: b"artifact".to_vec(),
        };
        let digest = format!("{:x}", Sha256::digest(b"artifact"));
        let result = download_verified_artifact(
            &store,
            &operation_id,
            "https://example.invalid/kiri",
            &digest,
            &path,
            1024,
            &executor,
            None,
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
                stdout: String::new(),
                stderr: String::new(),
                timed_out: true,
                cancelled: false,
                kill_uncertain: true,
            },
            args: Mutex::new(Vec::new()),
            output_content: Vec::new(),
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
            None,
        )
        .unwrap_err();
        assert_eq!(error.code, "PRX_ENV_INSTALL_TIMEOUT");
        assert_eq!(
            store.get_operation(&operation_id).unwrap().unwrap().state,
            "outcome_unknown"
        );
        assert!(store.retry(&operation_id).is_err());
    }
    #[test]
    fn linux_installation_uses_noninteractive_sudo_and_journals_mutation() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation_id = operation(&store);
        let executor = FakeExecutor {
            outcome: CommandOutcome {
                exit_code: Some(0),
                stdout: String::new(),
                stderr: String::new(),
                timed_out: false,
                cancelled: false,
                kill_uncertain: false,
            },
            args: Mutex::new(Vec::new()),
            output_content: Vec::new(),
        };
        let package = Path::new("/tmp/kiri-test.deb");
        let outcome = install_linux_package(
            &store,
            &operation_id,
            LinuxPackageManager::AptGet,
            package,
            &executor,
            None,
        )
        .unwrap();
        assert_eq!(outcome, InstallOutcome::Installed);
        let args = executor.args.lock().unwrap().clone();
        if running_as_root() {
            assert_eq!(args.first().map(String::as_str), Some("install"));
        } else {
            assert_eq!(args.first().map(String::as_str), Some("-n"));
            assert!(args.contains(&"apt-get".to_string()));
        }
        assert!(args.iter().any(|arg| arg.ends_with("kiri-test.deb")));
    }
}
