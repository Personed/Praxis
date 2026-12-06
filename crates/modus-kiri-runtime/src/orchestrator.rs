//! REV-004 preparation orchestration over the pinned REV-002 artifact matrix.
//!
//! This module sequences real acquisition/installation phases through the
//! persistent RuntimeManager state machine. It does not claim readiness: image
//! preparation and capability probes remain later phases.

use crate::adapters::{
    CommandExecutor, InstallOutcome, LinuxPackageManager, download_artifact, install_linux_package,
    install_windows_msi, validate_expected_sha256, verify_artifact,
};
use crate::{KiriRuntimeStore, RuntimeErrorReport, RuntimeManagerError, RuntimeOperation};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

const MATRIX_JSON: &str =
    include_str!("../../../docs/super-reviewer/kiri-compatibility-matrix.json");

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KiriArtifact {
    pub platform: String,
    pub arch: String,
    pub package: String,
    pub url: String,
    pub sha256: String,
    pub status: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PackageFormat {
    Msi,
    Deb,
    Rpm,
    Dmg,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcquisitionOutcome {
    Installed,
    RebootRequired,
}

fn error(code: &'static str, message: impl Into<String>) -> RuntimeManagerError {
    RuntimeManagerError {
        code,
        message: message.into(),
    }
}

pub fn pinned_artifacts() -> Result<Vec<KiriArtifact>, RuntimeManagerError> {
    let matrix: serde_json::Value = serde_json::from_str(MATRIX_JSON)
        .map_err(|error| error_invalid_matrix(error.to_string()))?;
    serde_json::from_value(
        matrix
            .get("artifacts")
            .cloned()
            .ok_or_else(|| error_invalid_matrix("missing artifacts"))?,
    )
    .map_err(|error| error_invalid_matrix(error.to_string()))
}

pub fn pinned_kiri_version() -> Result<String, RuntimeManagerError> {
    let matrix: serde_json::Value = serde_json::from_str(MATRIX_JSON)
        .map_err(|error| error_invalid_matrix(error.to_string()))?;
    matrix
        .get("kiriVersion")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| error_invalid_matrix("missing kiriVersion"))
}

pub fn pinned_matrix_version() -> Result<String, RuntimeManagerError> {
    let matrix: serde_json::Value = serde_json::from_str(MATRIX_JSON)
        .map_err(|error| error_invalid_matrix(error.to_string()))?;
    matrix
        .get("matrixVersion")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| error_invalid_matrix("missing matrixVersion"))
}

fn normalize_arch(arch: &str) -> &str {
    match arch {
        "x64" | "amd64" => "x86_64",
        "arm64" => "aarch64",
        other => other,
    }
}

fn parse_platform_token(platform: &str) -> Result<(String, String), RuntimeManagerError> {
    let normalized = platform.trim().to_ascii_lowercase();
    let separator = normalized
        .rsplit_once('-')
        .or_else(|| normalized.split_once('_'));
    let Some((os, arch)) = separator else {
        return Err(error(
            "PRX_ENV_UNSUPPORTED_PLATFORM",
            format!("platform token {platform} does not contain OS and architecture"),
        ));
    };
    if os.is_empty() || arch.is_empty() {
        return Err(error(
            "PRX_ENV_UNSUPPORTED_PLATFORM",
            format!("platform token {platform} does not contain OS and architecture"),
        ));
    }
    Ok((os.to_string(), normalize_arch(arch).to_string()))
}

/// Resolves the host package format from the platform token used by the
/// contract (`linux-x64`, `windows-x64`, `macos-arm64`, and native spellings).
/// Linux package ownership follows the concrete system package manager; no
/// Docker context or global engine state is inspected or changed here.
pub fn artifact_for_platform(platform: &str) -> Result<KiriArtifact, RuntimeManagerError> {
    let (os, arch) = parse_platform_token(platform)?;
    let os = os.as_str();
    let arch = arch.as_str();
    let format = match os {
        "windows" => PackageFormat::Msi,
        "macos" | "darwin" => PackageFormat::Dmg,
        "linux" if detect_linux_package_manager(true).is_some() => PackageFormat::Deb,
        "linux" if detect_linux_package_manager(false).is_some() => PackageFormat::Rpm,
        "linux" => {
            return Err(error(
                "PRX_ENV_UNSUPPORTED_PLATFORM",
                "no supported apt-get/dnf/zypper/yum package manager was detected",
            ));
        }
        _ => {
            return Err(error(
                "PRX_ENV_UNSUPPORTED_PLATFORM",
                format!("unsupported Kiri platform token {platform}"),
            ));
        }
    };
    select_artifact(if os == "darwin" { "macos" } else { os }, arch, format)
}

fn error_invalid_matrix(message: impl Into<String>) -> RuntimeManagerError {
    error(
        "PRX_ENV_UNSUPPORTED_PLATFORM",
        format!("invalid pinned Kiri matrix: {}", message.into()),
    )
}

/// Selects the pinned artifact for one concrete host package format. Planned
/// artifacts are integrity pins, not support evidence; execution evidence is
/// still recorded separately by REV-002/REV-016.
pub fn select_artifact(
    platform: &str,
    arch: &str,
    format: PackageFormat,
) -> Result<KiriArtifact, RuntimeManagerError> {
    let package_platform = match format {
        PackageFormat::Msi => "windows",
        PackageFormat::Deb => "linux-deb",
        PackageFormat::Rpm => "linux-rpm",
        PackageFormat::Dmg => "macos",
    };
    if platform != package_platform
        && !(platform == "linux" && package_platform.starts_with("linux-"))
    {
        return Err(error(
            "PRX_ENV_UNSUPPORTED_PLATFORM",
            format!("platform {platform} does not match package format {format:?}"),
        ));
    }
    pinned_artifacts()?
        .into_iter()
        .find(|artifact| artifact.platform == package_platform && artifact.arch == arch)
        .ok_or_else(|| {
            error(
                "PRX_ENV_UNSUPPORTED_PLATFORM",
                format!("no pinned Kiri artifact for {package_platform}/{arch}"),
            )
        })
}

fn detect_linux_package_manager(deb: bool) -> Option<LinuxPackageManager> {
    let candidates: &[(&str, LinuxPackageManager)] = if deb {
        &[
            ("/usr/bin/apt-get", LinuxPackageManager::AptGet),
            ("/bin/apt-get", LinuxPackageManager::AptGet),
        ]
    } else {
        &[
            ("/usr/bin/dnf", LinuxPackageManager::Dnf),
            ("/bin/dnf", LinuxPackageManager::Dnf),
            ("/usr/bin/zypper", LinuxPackageManager::Zypper),
            ("/bin/zypper", LinuxPackageManager::Zypper),
            ("/usr/bin/yum", LinuxPackageManager::Yum),
            ("/bin/yum", LinuxPackageManager::Yum),
        ]
    };
    candidates
        .iter()
        .find(|(path, _)| Path::new(path).is_file())
        .map(|(_, manager)| *manager)
}

fn system_installer(
    store: &KiriRuntimeStore,
    operation_id: &str,
    artifact: &KiriArtifact,
    package: &Path,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<InstallOutcome, RuntimeManagerError> {
    if artifact.package.ends_with(".msi") {
        return install_windows_msi(store, operation_id, package, executor, cancellation);
    }
    if artifact.package.ends_with(".deb") || artifact.package.ends_with(".rpm") {
        let manager =
            detect_linux_package_manager(artifact.package.ends_with(".deb")).ok_or_else(|| {
                error(
                    "PRX_ENV_UNSUPPORTED_PLATFORM",
                    "no supported apt-get/dnf/zypper/yum package manager was detected",
                )
            })?;
        return install_linux_package(
            store,
            operation_id,
            manager,
            package,
            executor,
            cancellation,
        );
    }
    Err(error(
        "PRX_ENV_UNSUPPORTED_PLATFORM",
        format!(
            "no production package installer implemented for {}",
            artifact.package
        ),
    ))
}

fn preflight_cache(cache_dir: &Path) -> Result<(), RuntimeManagerError> {
    std::fs::create_dir_all(cache_dir).map_err(|io_error| {
        error(
            "PRX_ENV_STORE",
            format!("could not create artifact cache: {io_error}"),
        )
    })?;
    let probe = cache_dir.join(format!(".write-probe-{}", uuid::Uuid::new_v4()));
    std::fs::write(&probe, b"probe").map_err(|io_error| {
        error(
            "PRX_ENV_DISK_FULL",
            format!("artifact cache is not writable: {io_error}"),
        )
    })?;
    std::fs::remove_file(&probe).map_err(|io_error| {
        error(
            "PRX_ENV_STORE",
            format!("could not remove artifact cache probe: {io_error}"),
        )
    })?;
    Ok(())
}

/// Runs download → verify → install as forward persistent phases. The returned
/// state is acquisition state only; it is never READY without subsequent
/// engine/image/capability probes.
pub fn acquire_and_install(
    store: &KiriRuntimeStore,
    operation: &RuntimeOperation,
    artifact: &KiriArtifact,
    cache_dir: &Path,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<AcquisitionOutcome, RuntimeManagerError> {
    validate_expected_sha256(&artifact.sha256)?;
    let package_path: PathBuf = cache_dir.join(&artifact.package);
    let entry_stage = operation.stage.clone();
    let mut stage = store
        .get_operation(&operation.operation_id)?
        .map(|current| current.stage)
        .unwrap_or_else(|| operation.stage.clone());

    if stage == "detect" {
        store.advance_stage(&operation.operation_id, "detect", "preflight")?;
        stage = "preflight".to_string();
    }
    if stage == "preflight" {
        if let Err(preflight_error) = preflight_cache(cache_dir) {
            return Err(record_failure(
                store,
                &operation.operation_id,
                "preflight",
                preflight_error,
            ));
        }
        store.advance_stage(&operation.operation_id, "preflight", "download")?;
        stage = "download".to_string();
    }
    if stage == "download" {
        if let Err(download_error) = download_artifact(
            store,
            &operation.operation_id,
            &artifact.url,
            &artifact.sha256,
            &package_path,
            100 * 1024 * 1024,
            executor,
            cancellation,
        ) {
            return Err(record_failure(
                store,
                &operation.operation_id,
                "download",
                download_error,
            ));
        }
        store.advance_stage(&operation.operation_id, "download", "verify")?;
        stage = "verify".to_string();
    }
    if stage == "verify" {
        if let Err(verify_error) = verify_artifact(
            store,
            &operation.operation_id,
            &package_path,
            &artifact.sha256,
            100 * 1024 * 1024,
        ) {
            return Err(record_failure(
                store,
                &operation.operation_id,
                "verify",
                verify_error,
            ));
        }
        store.advance_stage(&operation.operation_id, "verify", "install")?;
        stage = "install".to_string();
    }
    if stage != "install" {
        return Err(RuntimeManagerError::conflict(format!(
            "acquisition cannot resume from stage {stage}"
        )));
    }
    if entry_stage == "install" {
        // A retry/resume crosses process boundaries. Re-observe artifact
        // integrity before executing the installer again; verification is
        // deterministic and does not replay the installation mutation.
        if let Err(verify_error) = verify_artifact(
            store,
            &operation.operation_id,
            &package_path,
            &artifact.sha256,
            100 * 1024 * 1024,
        ) {
            return Err(record_failure(
                store,
                &operation.operation_id,
                "verify",
                verify_error,
            ));
        }
    }

    match system_installer(
        store,
        &operation.operation_id,
        artifact,
        &package_path,
        executor,
        cancellation,
    ) {
        Ok(InstallOutcome::Installed) => {
            store.advance_stage(&operation.operation_id, "install", "configure_os_engine")?;
            Ok(AcquisitionOutcome::Installed)
        }
        Ok(InstallOutcome::RebootRequired) => {
            store.mark_reboot_required(&operation.operation_id)?;
            Ok(AcquisitionOutcome::RebootRequired)
        }
        Err(install_error) => Err(record_failure(
            store,
            &operation.operation_id,
            "install",
            install_error,
        )),
    }
}

/// Records an operational acquisition failure unless the operation is already
/// outcome_unknown. Returns the original machine error to the caller.
pub fn record_failure(
    store: &KiriRuntimeStore,
    operation_id: &str,
    stage: &str,
    failure: RuntimeManagerError,
) -> RuntimeManagerError {
    let uncertain = store
        .get_operation(operation_id)
        .ok()
        .flatten()
        .is_some_and(|operation| operation.state == "outcome_unknown");
    if !uncertain {
        let diagnostic_id = format!("diag-{}", uuid::Uuid::new_v4());
        let (summary, user_action, retryable) = match failure.code {
            "PRX_ENV_DOWNLOAD_HTTP" => (
                "Não foi possível baixar o ambiente de revisão.",
                "Verificar rede/proxy e tentar novamente.",
                true,
            ),
            "PRX_ENV_INTEGRITY_FAILED" => (
                "A verificação de integridade do ambiente de revisão falhou.",
                "Repetir a aquisição; o artefato inválido foi descartado antes da execução.",
                true,
            ),
            "PRX_ENV_INSTALL_TIMEOUT" => (
                "A preparação do ambiente excedeu o tempo limite.",
                "Tentar novamente após confirmar que a operação anterior terminou.",
                true,
            ),
            "PRX_ENV_UNSUPPORTED_PLATFORM" => (
                "Esta plataforma ainda não tem instalação automática homologada.",
                "Usar uma combinação homologada quando ela for anunciada.",
                false,
            ),
            _ => (
                "Não foi possível preparar o ambiente de revisão.",
                "Inspecionar o diagnóstico e tentar novamente quando a causa estiver corrigida.",
                false,
            ),
        };
        let report = RuntimeErrorReport {
            schema_version: 1,
            code: failure.code.to_string(),
            operation_id: operation_id.to_string(),
            stage: stage.to_string(),
            summary: summary.to_string(),
            observed_cause: failure.message.clone(),
            impact: "A revisão aguarda a preparação do ambiente.".to_string(),
            retryable,
            user_action: user_action.to_string(),
            diagnostic_id,
            sanitized: true,
        };
        if failure.code == "PRX_ENV_PERMISSION_REQUIRED" {
            let _ = store.fail_operation_needs_system_action(operation_id, &report);
        } else {
            let _ = store.fail_operation(operation_id, &report);
        }
    }
    failure
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::EnsureReadyRequest;
    use crate::adapters::CommandOutcome;
    use crate::RuntimeManagerError;
    use sha2::Digest;
    use std::sync::Mutex;
    use std::time::Duration;

    struct WritingExecutor {
        content: &'static [u8],
        calls: Mutex<Vec<Vec<String>>>,
    }

    impl CommandExecutor for WritingExecutor {
        fn execute(
            &self,
            _program: &Path,
            args: &[String],
            _timeout: Duration,
            _cancellation: Option<&AtomicBool>,
        ) -> Result<CommandOutcome, String> {
            self.calls.lock().unwrap().push(args.to_vec());
            if let Some(index) = args.iter().position(|arg| arg == "--output") {
                std::fs::write(&args[index + 1], self.content)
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

    fn unique_cache_dir() -> std::path::PathBuf {
        let path =
            std::env::temp_dir().join(format!("kiri-orchestrator-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn operation(store: &KiriRuntimeStore) -> RuntimeOperation {
        store
            .ensure_ready(&EnsureReadyRequest {
                request_id: "request".into(),
                consumer_id: "consumer".into(),
                installation_id: "installation".into(),
                compatible_profile_key: "linux-x64/profile".into(),
                platform: "linux-x64".into(),
                artifact_version: "0.3.0".into(),
                artifact_digest: "digest".into(),
                manifest_selected: "matrix".into(),
                ownership: "managed".into(),
            })
            .unwrap()
    }

    #[test]
    fn selects_exact_pinned_matrix_artifacts() {
        let windows = select_artifact("windows", "x86_64", PackageFormat::Msi).unwrap();
        assert_eq!(
            windows.url,
            "https://github.com/libracoder/kiri/releases/download/v0.3.0/Kiri-0.3.0-x86_64.msi"
        );
        assert_eq!(
            windows.sha256,
            "54a4908b9d8818cf6d5c6d9d4e4574513bf67e04463794c4587c68d6a83c5de7"
        );
        let mac = select_artifact("macos", "aarch64", PackageFormat::Dmg).unwrap();
        assert_eq!(
            mac.sha256,
            "efa89acd6fa0223b417a23d36e86eaa3f03c32f5ec348b15ab9a0ac703ef1282"
        );
    }

    #[test]
    fn acquisition_advances_real_phases_but_never_marks_ready_without_probes() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation(&store);
        let artifact = select_artifact("linux", "x86_64", PackageFormat::Deb).unwrap();
        let executor = WritingExecutor {
            content: b"package",
            calls: Mutex::new(Vec::new()),
        };
        // The artifact pin intentionally mismatches this fixture package: the
        // orchestrator must fail at verify instead of executing the installer.
        let error = acquire_and_install(
            &store,
            &operation,
            &artifact,
            &unique_cache_dir(),
            &executor,
            None,
        )
        .unwrap_err();
        assert_eq!(error.code, "PRX_ENV_INTEGRITY_FAILED");
        let current = store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap();
        assert_eq!(current.stage, "verify");
        assert_eq!(current.state, "failed");
        assert_eq!(executor.calls.lock().unwrap().len(), 1);
    }
    #[test]
    fn verified_unsupported_package_stops_before_installer_execution() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation(&store);
        let mut artifact = select_artifact("macos", "aarch64", PackageFormat::Dmg).unwrap();
        artifact.sha256 = format!("{:x}", sha2::Sha256::digest(b"package"));
        let executor = WritingExecutor {
            content: b"package",
            calls: Mutex::new(Vec::new()),
        };
        let error = acquire_and_install(
            &store,
            &operation,
            &artifact,
            &unique_cache_dir(),
            &executor,
            None,
        )
        .unwrap_err();
        assert_eq!(error.code, "PRX_ENV_UNSUPPORTED_PLATFORM");
        assert_eq!(
            executor.calls.lock().unwrap().len(),
            1,
            "only download ran; installer was not executed"
        );
        let current = store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap();
        assert_eq!(current.stage, "install");
        assert_eq!(current.state, "failed");
    }

    #[test]
    fn permission_required_becomes_a_system_action_preparation_blocker() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation(&store);
        let error = record_failure(
            &store,
            &operation.operation_id,
            "install",
            RuntimeManagerError {
                code: "PRX_ENV_PERMISSION_REQUIRED",
                message: "non-interactive sudo is unavailable".into(),
            },
        );
        assert_eq!(error.code, "PRX_ENV_PERMISSION_REQUIRED");
        let current = store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap();
        assert_eq!(current.state, "needs_system_action");
        assert_eq!(current.stage, "install");
        let events = store.read_events(&operation.operation_id, 0).unwrap();
        assert!(
            events
                .iter()
                .any(|event| event["type"] == "operation.needs_system_action"),
            "system-action blocker must be durably journaled"
        );
    }

    #[test]
    fn parses_host_architecture_with_underscore() {
        assert_eq!(
            parse_platform_token("linux-x86_64").unwrap(),
            ("linux".to_string(), "x86_64".to_string())
        );
        assert_eq!(
            parse_platform_token("linux_x86_64").unwrap(),
            ("linux".to_string(), "x86_64".to_string())
        );
        assert_eq!(
            parse_platform_token("windows-x64").unwrap(),
            ("windows".to_string(), "x86_64".to_string())
        );
    }
}
