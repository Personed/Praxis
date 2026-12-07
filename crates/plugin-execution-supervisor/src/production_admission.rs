//! Production admission plumbing. The default policy remains deny: this
//! module only admits catalog entries when an installation config explicitly
//! enables production admission, a protected external trust root exists, and
//! the host platform assessment is complete.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use modus_plugin_execution_protocol::plugin_catalog::PluginCatalogEntry;
use modus_plugin_execution_protocol::plugin_manifest::{
    ManifestValidationError, PluginManifest, TEST_VERIFYING_KEY_BYTES,
};
use serde::{Deserialize, Serialize};

use super::hex_sha256;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProductionConfigError {
    UnsupportedPlatform,
    MissingInstallConfig,
    UnprotectedInstallConfig,
    MalformedInstallConfig,
    InvalidTrustRootEncoding,
    TestTrustRootRejected,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProductionAdmissionConfig {
    trust_root: [u8; 32],
    production_admission_enabled: bool,
}

impl ProductionAdmissionConfig {
    #[cfg(test)]
    pub fn new_for_test(trust_root: [u8; 32], production_admission_enabled: bool) -> Self {
        Self {
            trust_root,
            production_admission_enabled,
        }
    }

    pub fn trust_root(&self) -> &[u8; 32] {
        &self.trust_root
    }

    pub fn production_admission_enabled(&self) -> bool {
        self.production_admission_enabled
    }

    pub fn load(path: &Path) -> Result<Self, ProductionConfigError> {
        if !cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            return Err(ProductionConfigError::UnsupportedPlatform);
        }
        let initial_metadata =
            fs::symlink_metadata(path).map_err(|_| ProductionConfigError::MissingInstallConfig)?;
        if initial_metadata.file_type().is_symlink() {
            return Err(ProductionConfigError::UnprotectedInstallConfig);
        }
        if !initial_metadata.is_file() {
            return Err(ProductionConfigError::MissingInstallConfig);
        }
        if initial_metadata.len() > 4096 {
            return Err(ProductionConfigError::MalformedInstallConfig);
        }
        let path =
            fs::canonicalize(path).map_err(|_| ProductionConfigError::MissingInstallConfig)?;
        let metadata =
            fs::metadata(&path).map_err(|_| ProductionConfigError::MissingInstallConfig)?;
        validate_install_config_protection(&path, &metadata)?;
        let contents =
            fs::read_to_string(&path).map_err(|_| ProductionConfigError::MalformedInstallConfig)?;
        let file: ProductionAdmissionConfigFile = serde_json::from_str(&contents)
            .map_err(|_| ProductionConfigError::MalformedInstallConfig)?;
        let key_bytes = hex::decode(file.trust_root_ed25519_hex)
            .map_err(|_| ProductionConfigError::InvalidTrustRootEncoding)?;
        let trust_root: [u8; 32] = key_bytes
            .try_into()
            .map_err(|_| ProductionConfigError::InvalidTrustRootEncoding)?;
        validate_trust_root_not_test_key(&trust_root, !cfg!(debug_assertions))?;
        Ok(Self {
            trust_root,
            production_admission_enabled: file.production_admission_enabled,
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProductionAdmissionConfigFile {
    trust_root_ed25519_hex: String,
    production_admission_enabled: bool,
}

fn validate_trust_root_not_test_key(
    trust_root: &[u8; 32],
    production_build: bool,
) -> Result<(), ProductionConfigError> {
    if production_build && trust_root == &TEST_VERIFYING_KEY_BYTES {
        Err(ProductionConfigError::TestTrustRootRejected)
    } else {
        Ok(())
    }
}

fn validate_install_config_protection(
    _path: &Path,
    metadata: &fs::Metadata,
) -> Result<(), ProductionConfigError> {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.mode() & 0o022 != 0 {
            return Err(ProductionConfigError::UnprotectedInstallConfig);
        }
        let owner = metadata.uid();
        // SAFETY: geteuid has no arguments or memory safety obligations.
        let effective_user = unsafe { libc::geteuid() };
        if owner != effective_user && owner != 0 {
            return Err(ProductionConfigError::UnprotectedInstallConfig);
        }
    }
    Ok(())
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct LinuxHostPlatformAssessment {
    architecture_x86_64: bool,
    delegated_cgroup_v2: bool,
    unprivileged_userns: bool,
    landlock_abi: Option<u32>,
    seccomp_kill_process: bool,
}

impl LinuxHostPlatformAssessment {
    pub fn assess_uncached() -> Self {
        assess_platform_uncached()
    }

    pub fn cached() -> Self {
        static CACHE: OnceLock<LinuxHostPlatformAssessment> = OnceLock::new();
        CACHE.get_or_init(assess_platform_uncached).clone()
    }

    pub fn missing_controls(&self) -> Vec<&'static str> {
        let mut missing = Vec::new();
        if !self.architecture_x86_64 {
            missing.push("x86-64");
        }
        if !self.delegated_cgroup_v2 {
            missing.push("delegated-cgroup-v2");
        }
        if !self.unprivileged_userns {
            missing.push("unprivileged-userns");
        }
        if self.landlock_abi.unwrap_or(0) < 3 {
            missing.push("landlock-abi>=3");
        }
        if !self.seccomp_kill_process {
            missing.push("seccomp-kill-process");
        }
        missing
    }

    pub fn is_complete(&self) -> bool {
        self.missing_controls().is_empty()
    }
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn assess_platform_uncached() -> LinuxHostPlatformAssessment {
    LinuxHostPlatformAssessment {
        architecture_x86_64: true,
        delegated_cgroup_v2: super::LinuxCgroupV2::discover()
            .and_then(|cgroup| cgroup.require_delegated_controllers())
            .is_ok(),
        unprivileged_userns: assess_unprivileged_userns(),
        landlock_abi: assess_landlock_abi(),
        seccomp_kill_process: assess_seccomp_kill_process(),
    }
}

#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
fn assess_platform_uncached() -> LinuxHostPlatformAssessment {
    LinuxHostPlatformAssessment {
        architecture_x86_64: false,
        delegated_cgroup_v2: false,
        unprivileged_userns: false,
        landlock_abi: None,
        seccomp_kill_process: false,
    }
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn assess_unprivileged_userns() -> bool {
    let sysctl_enabled = fs::read_to_string("/proc/sys/kernel/unprivileged_userns_clone")
        .map(|value| value.trim() == "1")
        .unwrap_or(true);
    sysctl_enabled && probe_unprivileged_user_namespace_clone()
}

/// Clone a short-lived child directly into a user namespace. This is an
/// capability probe rather than a sysctl guess: Ubuntu's AppArmor restriction
/// remains `1` even when the current process is selectively allowed by its
/// profile, so inspecting only sysctls cannot represent that state.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn probe_unprivileged_user_namespace_clone() -> bool {
    let pid = unsafe {
        // SAFETY: the child does not touch shared runtime state and immediately
        // exits. The parent waits for it. A null stack is correct here because
        // CLONE_VM is absent: the child receives copy-on-write memory, exactly
        // as in fork(2).
        libc::syscall(
            libc::SYS_clone,
            (libc::CLONE_NEWUSER | libc::SIGCHLD) as usize,
            0usize,
            0usize,
            0usize,
            0usize,
        )
    };
    if pid == 0 {
        unsafe { libc::_exit(0) };
    }
    if pid < 0 {
        return false;
    }
    let mut status = 0;
    let waited = unsafe {
        // SAFETY: status points to writable memory and pid is the child cloned
        // above. No options are needed because SIGCHLD is the exit signal.
        libc::waitpid(pid as libc::pid_t, &mut status, 0)
    };
    waited as i64 == pid && libc::WIFEXITED(status) && libc::WEXITSTATUS(status) == 0
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn assess_landlock_abi() -> Option<u32> {
    const LANDLOCK_CREATE_RULESET_VERSION: u32 = 1;
    // SAFETY: a null ruleset attribute with VERSION queries the kernel ABI and
    // has no memory safety obligations.
    let result = unsafe {
        libc::syscall(
            libc::SYS_landlock_create_ruleset,
            std::ptr::null::<u8>(),
            0usize,
            LANDLOCK_CREATE_RULESET_VERSION,
        )
    };
    (result >= 0).then_some(result as u32)
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn assess_seccomp_kill_process() -> bool {
    fs::read_to_string("/proc/sys/kernel/seccomp/actions_avail")
        .map(|actions| {
            actions
                .split_whitespace()
                .any(|action| action == "kill_process")
        })
        .unwrap_or(false)
}

#[derive(Clone, Debug)]
pub struct ProductionAdmissionGate {
    config_error: Option<ProductionConfigError>,
    trust_root: Option<[u8; 32]>,
    production_admission_enabled: bool,
    platform: LinuxHostPlatformAssessment,
}

impl ProductionAdmissionGate {
    pub fn from_install_config(path: &Path) -> Self {
        let platform = LinuxHostPlatformAssessment::cached();
        match ProductionAdmissionConfig::load(path) {
            Ok(config) => Self {
                config_error: None,
                trust_root: Some(config.trust_root),
                production_admission_enabled: config.production_admission_enabled,
                platform,
            },
            Err(error) => Self {
                config_error: Some(error),
                trust_root: None,
                production_admission_enabled: false,
                platform,
            },
        }
    }

    #[cfg(test)]
    pub fn new_for_test(
        config: ProductionAdmissionConfig,
        platform: LinuxHostPlatformAssessment,
    ) -> Self {
        Self {
            config_error: None,
            trust_root: Some(config.trust_root),
            production_admission_enabled: config.production_admission_enabled,
            platform,
        }
    }

    fn available_trust_root(&self) -> Result<[u8; 32], ProductionAdmissionRejection> {
        if let Some(error) = &self.config_error {
            return Err(ProductionAdmissionRejection::Config(error.clone()));
        }
        if !self.production_admission_enabled {
            return Err(ProductionAdmissionRejection::ProductionDisabled);
        }
        let missing = self.platform.missing_controls();
        if !missing.is_empty() {
            return Err(ProductionAdmissionRejection::PlatformIncomplete(missing));
        }
        self.trust_root.ok_or(ProductionAdmissionRejection::Config(
            ProductionConfigError::MissingInstallConfig,
        ))
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProductionAdmissionRejection {
    Config(ProductionConfigError),
    ProductionDisabled,
    PlatformIncomplete(Vec<&'static str>),
    PluginIdMismatch,
    Manifest(ManifestValidationError),
    ScopeUnavailable,
    ArtifactHashMismatch,
    ArtifactExceedsSessionFrame,
    ClockUnavailable,
    SpawnFailed,
    ExecutionFailed,
}

impl ProductionAdmissionRejection {
    pub fn reason(&self) -> String {
        match self {
            Self::Config(error) => format!("config-{error:?}"),
            Self::ProductionDisabled => "production-disabled".into(),
            Self::PlatformIncomplete(missing) => format!("platform-missing-{}", missing.join(",")),
            Self::PluginIdMismatch => "plugin-id-mismatch".into(),
            Self::Manifest(error) => format!("manifest-{error:?}"),
            Self::ScopeUnavailable => "scope-unavailable".into(),
            Self::ArtifactHashMismatch => "artifact-hash-mismatch".into(),
            Self::ArtifactExceedsSessionFrame => "artifact-exceeds-session-frame".into(),
            Self::ClockUnavailable => "clock-unavailable".into(),
            Self::SpawnFailed => "spawn-failed".into(),
            Self::ExecutionFailed => "execution-failed".into(),
        }
    }
}

pub struct ValidatedProductionAdmission {
    pub manifest: PluginManifest,
    pub canonical_fs_read_scope: Option<PathBuf>,
    pub artifact_sha256: String,
}

impl ValidatedProductionAdmission {
    pub fn validate_catalog_entry(
        entry: &PluginCatalogEntry,
        trust_root: &[u8; 32],
        now_epoch: u64,
    ) -> Result<Self, ProductionAdmissionRejection> {
        let manifest = PluginManifest::parse(&entry.manifest_json)
            .map_err(ProductionAdmissionRejection::Manifest)?;
        manifest
            .validate_structure(now_epoch)
            .map_err(ProductionAdmissionRejection::Manifest)?;
        manifest
            .verify_signature(trust_root)
            .map_err(ProductionAdmissionRejection::Manifest)?;
        if manifest.plugin_id != entry.plugin_id {
            return Err(ProductionAdmissionRejection::PluginIdMismatch);
        }
        let artifact_sha256 = hex_sha256(&entry.artifact_bytes);
        if artifact_sha256 != manifest.artifact_sha256 {
            return Err(ProductionAdmissionRejection::ArtifactHashMismatch);
        }
        let canonical_fs_read_scope = manifest
            .fs_read_scope()
            .map(|scope| {
                fs::canonicalize(scope).map_err(|_| ProductionAdmissionRejection::ScopeUnavailable)
            })
            .transpose()?;
        Ok(Self {
            manifest,
            canonical_fs_read_scope,
            artifact_sha256,
        })
    }

    pub fn capability_mask(&self) -> u64 {
        if self.canonical_fs_read_scope.is_some() {
            modus_plugin_execution_protocol::WASM_CAPABILITY_FS_READ
        } else {
            0
        }
    }
}

pub(crate) fn signed_catalog_manifest_json(
    artifact: &[u8],
    signing_key_bytes: &[u8; 32],
    plugin_id: &str,
    capability: &str,
    scope: Option<&str>,
) -> String {
    use modus_plugin_execution_protocol::plugin_manifest::{
        PluginCapabilityDeclaration, PluginDeclaredLimits, PluginManifestPayload,
        sign_payload_with_key,
    };

    let payload = PluginManifestPayload {
        artifact_sha256: hex_sha256(artifact),
        plugin_id: plugin_id.into(),
        version: "1.0.0".into(),
        capabilities_declaradas: vec![PluginCapabilityDeclaration {
            capability: capability.into(),
            scope: scope.map(str::to_owned),
        }],
        limits: PluginDeclaredLimits {
            fuel: 1_000_000,
            memory: 8 * 1024 * 1024,
        },
        expiry_epoch: 4_102_444_800,
    };
    let signature = sign_payload_with_key(&payload, signing_key_bytes);
    let manifest = PluginManifest {
        artifact_sha256: payload.artifact_sha256.clone(),
        plugin_id: payload.plugin_id.clone(),
        version: payload.version.clone(),
        capabilities_declaradas: payload.capabilities_declaradas.clone(),
        limits: payload.limits.clone(),
        expiry_epoch: payload.expiry_epoch,
        signature,
    };
    serde_json::to_string(&manifest).expect("test catalog manifest serialization")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_build_rejects_committed_test_trust_root() {
        assert_eq!(
            validate_trust_root_not_test_key(&TEST_VERIFYING_KEY_BYTES, true),
            Err(ProductionConfigError::TestTrustRootRejected)
        );
        assert!(validate_trust_root_not_test_key(&TEST_VERIFYING_KEY_BYTES, false).is_ok());
    }

    #[test]
    fn incomplete_platform_reports_every_missing_control() {
        let platform = LinuxHostPlatformAssessment {
            architecture_x86_64: false,
            delegated_cgroup_v2: false,
            unprivileged_userns: false,
            landlock_abi: Some(2),
            seccomp_kill_process: false,
        };
        assert_eq!(
            platform.missing_controls(),
            vec![
                "x86-64",
                "delegated-cgroup-v2",
                "unprivileged-userns",
                "landlock-abi>=3",
                "seccomp-kill-process"
            ]
        );
    }

    #[test]
    fn default_disabled_gate_denies_before_platform_or_signature() {
        let config = ProductionAdmissionConfig::new_for_test([1; 32], false);
        let platform = LinuxHostPlatformAssessment {
            architecture_x86_64: true,
            delegated_cgroup_v2: true,
            unprivileged_userns: true,
            landlock_abi: Some(3),
            seccomp_kill_process: true,
        };
        let gate = ProductionAdmissionGate::new_for_test(config, platform);
        assert_eq!(
            gate.available_trust_root(),
            Err(ProductionAdmissionRejection::ProductionDisabled)
        );
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[test]
    fn install_config_loads_external_key_and_rejects_writable_file() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("modus-l5-config-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("plugin-admission.json");
        let key =
            modus_plugin_execution_protocol::plugin_manifest::verifying_key_bytes_for_signing_key(
                &[9; 32],
            );
        let contents = format!(
            "{{\"trust_root_ed25519_hex\":\"{}\",\"production_admission_enabled\":true}}",
            hex::encode(key)
        );
        fs::write(&path, contents).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        let loaded = ProductionAdmissionConfig::load(&path).unwrap();
        assert_eq!(loaded.trust_root(), &key);
        assert!(loaded.production_admission_enabled());
        let link = dir.join("plugin-admission-link.json");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert_eq!(
            ProductionAdmissionConfig::load(&link),
            Err(ProductionConfigError::UnprotectedInstallConfig)
        );
        fs::set_permissions(&path, fs::Permissions::from_mode(0o666)).unwrap();
        assert_eq!(
            ProductionAdmissionConfig::load(&path),
            Err(ProductionConfigError::UnprotectedInstallConfig)
        );
        let _ = fs::remove_dir_all(&dir);
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum PluginCatalogOutcome {
    Executed {
        plugin_id: String,
        results: Vec<i64>,
    },
    Rejected {
        plugin_id: String,
        rejection: ProductionAdmissionRejection,
    },
}

pub struct PluginCatalogExecutionReport {
    pub outcomes: Vec<PluginCatalogOutcome>,
    pub cleanup_failed: bool,
}

fn emit_admission_decision(plugin_id: &str, decision: &str, reason: &str) {
    eprintln!(
        "telemetry: admission-decision plugin={plugin_id:?} decision={decision} reason={reason}"
    );
}

fn reject_catalog_entry(
    plugin_id: &str,
    rejection: ProductionAdmissionRejection,
) -> PluginCatalogOutcome {
    emit_admission_decision(plugin_id, "deny", &rejection.reason());
    PluginCatalogOutcome::Rejected {
        plugin_id: plugin_id.to_owned(),
        rejection,
    }
}

/// Process-wide runtime-owned hostcall rate limiter registry for the
/// production catalog path. Reused across all catalog worker sessions so the
/// rolling per-plugin budget cannot be reset by repeated invocations.
#[cfg(target_os = "linux")]
fn catalog_hostcall_rate_limiters()
-> &'static modus_plugin_execution_protocol::worker_admission::PluginHostcallRateLimiterRegistry {
    static REGISTRY: std::sync::OnceLock<
        modus_plugin_execution_protocol::worker_admission::PluginHostcallRateLimiterRegistry,
    > = std::sync::OnceLock::new();
    REGISTRY.get_or_init(
        modus_plugin_execution_protocol::worker_admission::PluginHostcallRateLimiterRegistry::default,
    )
}

#[cfg(target_os = "linux")]
fn execute_valid_catalog_entry(
    entry: &PluginCatalogEntry,
    admission: ValidatedProductionAdmission,
    pool: &super::linux_cgroup::WorkerPoolCgroupLease,
    entrypoint: &str,
    generation: u64,
) -> Result<Vec<i64>, ProductionAdmissionRejection> {
    use modus_plugin_execution_protocol::resource_policy::APPROVED_RESOURCE_POLICY;
    use modus_plugin_execution_protocol::worker_admission::{
        AssessedWorker, PlatformAssessment, PluginHostcallRateLimiterRegistry, WorkerTransport,
    };
    use modus_plugin_execution_protocol::{
        HostProvenance, HostTrustLevel, InvocationOutcome, MAX_IPC_FRAME_BYTES,
    };
    use std::time::{Duration, Instant};

    // Pre-transfer ceiling: the session Execute frame carries the artifact
    // inline, so the artifact is bounded by the IPC frame ceiling. Larger
    // production transfer would require chunked transfer and stays out of
    // scope. This check runs before the worker process exists, so a
    // rejection here is proof that no artifact byte was transferred.
    if entry.artifact_bytes.len() > MAX_IPC_FRAME_BYTES / 2 {
        return Err(ProductionAdmissionRejection::ArtifactExceedsSessionFrame);
    }
    let provenance = HostProvenance::from_host_catalog(
        &admission.manifest.plugin_id,
        &admission.manifest.version,
        &admission.artifact_sha256,
        "production-catalog",
        HostTrustLevel::Verified,
        "catalog-session",
        "catalog-workspace",
        "catalog-run",
        generation,
    )
    .map_err(|_| ProductionAdmissionRejection::SpawnFailed)?;
    let identity = super::linux_cgroup::WorkerCgroupIdentity::from_provenance(&provenance);
    let cgroup = pool
        .prepare_worker(identity, super::REQUIRED_POLICY)
        .map_err(|_| ProductionAdmissionRejection::SpawnFailed)?;
    let challenge = super::create_bootstrap_challenge()
        .map_err(|_| ProductionAdmissionRejection::SpawnFailed)?;
    let supervisor_path =
        std::env::current_exe().map_err(|_| ProductionAdmissionRejection::SpawnFailed)?;
    let worker_path = super::resolve_bundled_worker_path(&supervisor_path)
        .map_err(|_| ProductionAdmissionRejection::SpawnFailed)?;
    // Process-backed spawn into the pool leaf with the shared session
    // machinery: atomic placement verification, birth isolation, nonblocking
    // pipes and the same-PID readiness/seccomp/environ barrier all complete
    // before the transport exists. Failures terminate and reap the tree
    // inside the bounded lifecycle budget; no artifact byte exists in the
    // session channel because none has been sent yet.
    let mut transport = super::linux_session_transport::spawn_session_worker_in_lease(
        cgroup,
        &worker_path,
        &challenge,
        admission.manifest.limits.fuel,
        admission.manifest.limits.memory as u64,
    )
    .map_err(|reason| {
        eprintln!("catalog-session spawn failed: {reason}");
        ProductionAdmissionRejection::SpawnFailed
    })?;
    // Exact-process control readbacks, fail-closed: any unreadable control
    // terminates the worker rather than emitting vacuous evidence. This is
    // the last verification before the assessment is constructed — artifact
    // bytes transfer only after every control is proven active.
    if let Err(reason) =
        super::linux_session_transport::read_back_exact_controls(&transport, "catalog-session")
    {
        eprintln!("catalog-session controls readback failed: {reason}");
        transport.request_termination();
        let _ = transport.reap_until(Instant::now() + Duration::from_secs(10));
        return Err(ProductionAdmissionRejection::SpawnFailed);
    }
    let worker_pid = transport.worker_pid();

    // SAFETY: every control in REQUIRED_LINUX_CONTROLS is active on the
    // exact spawned process: cgroup placement was verified atomically and
    // namespace/seccomp/Landlock isolation at birth; the worker enforces
    // its own lockdown before the handshake; the exact-process control
    // readbacks above passed; artifact bytes have not been transferred —
    // the Execute frame is the first payload the worker can ever receive,
    // and the session handshake precedes it.
    let assessment = unsafe {
        PlatformAssessment::from_adapter(
            provenance.clone(),
            super::REQUIRED_POLICY,
            super::REQUIRED_LINUX_CONTROLS.iter().copied(),
        )
    };
    // SAFETY: the transport addresses the same process the assessment
    // describes, controls were verified active above, and no guest bytes
    // were transferred before this pair was assessed.
    let assessed = unsafe { AssessedWorker::from_adapter(assessment, transport) };

    // Single-use admission token preserved from the opcode path: bound to
    // the exact worker pid and consumed before the broker is constructed.
    let mut token = super::SingleUseAdmissionToken::new(admission.artifact_sha256.clone());
    token.bind_worker(worker_pid);
    if token
        .consume_for_worker(worker_pid, &admission.artifact_sha256)
        .is_err()
    {
        return Err(ProductionAdmissionRejection::ExecutionFailed);
    }
    let mut broker = super::FsReadBroker::new(
        admission.canonical_fs_read_scope.clone(),
        Some(token),
        worker_pid,
        admission.artifact_sha256.clone(),
    );
    // Host-grant layer replaces the opcode load-time capability mask with an
    // equivalent-or-stronger mechanism: the declared capabilities are granted
    // to the WorkerSession, which rejects any Invoke frame for an undeclared
    // capability at the frame boundary — before broker dispatch and before
    // any file access — rather than relying on load-time masking alone.
    let host_granted_capabilities: Vec<String> = if admission.canonical_fs_read_scope.is_some() {
        vec![modus_plugin_execution_protocol::plugin_manifest::FS_READ_CAPABILITY.to_owned()]
    } else {
        Vec::new()
    };
    // Runtime-owned rate limiter registry: one process-wide instance reused
    // across every catalog execution, as required by the safety contract of
    // `HostAuthorization::from_permission_broker` — a per-session registry
    // would reset the rolling 256/plugin/second budget on every invocation.
    let limiters = catalog_hostcall_rate_limiters();
    use base64::Engine;
    let artifact_base64 = base64::engine::general_purpose::STANDARD.encode(&entry.artifact_bytes);
    let payload = serde_json::json!({
        "artifact_base64": artifact_base64,
        "export": entrypoint,
        "fuel_limit": admission.manifest.limits.fuel,
        "memory_limit_bytes": admission.manifest.limits.memory as u64,
    });
    // The caller deadline is the approved total execution budget exactly:
    // `WorkerSession::execute_until` applies it across the whole invoke
    // loop, so the overall execution can never exceed the approved policy.
    let deadline =
        Instant::now() + Duration::from_millis(APPROVED_RESOURCE_POLICY.execution_timeout_ms);
    let result = super::execute_assessed_worker(
        assessed,
        provenance,
        host_granted_capabilities,
        &limiters,
        &challenge,
        "plugin.wasm.invoke",
        payload,
        deadline,
        |invocation| {
            super::linux_session_adapter::broker_fs_read_outcome(
                &mut broker,
                invocation.capability(),
                invocation.payload(),
            )
        },
    );
    broker.mark_worker_dead();
    let outcome = result.map_err(|error| {
        eprintln!("catalog-session execution failed: {error:?}");
        ProductionAdmissionRejection::ExecutionFailed
    })?;
    match outcome {
        InvocationOutcome::Success(result) => result
            .get("results")
            .and_then(serde_json::Value::as_array)
            .map(|items| items.iter().filter_map(serde_json::Value::as_i64).collect())
            .ok_or(ProductionAdmissionRejection::ExecutionFailed),
        _ => Err(ProductionAdmissionRejection::ExecutionFailed),
    }
}

fn production_now_epoch() -> Option<u64> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_secs())
}

#[cfg(target_os = "linux")]
pub fn execute_plugin_catalog(
    source: &mut dyn modus_plugin_execution_protocol::plugin_catalog::PluginCatalogSource,
    gate: &ProductionAdmissionGate,
    entrypoint: &str,
) -> PluginCatalogExecutionReport {
    let entries = source.entries();
    let now_epoch = match production_now_epoch() {
        Some(epoch) => epoch,
        None => {
            return PluginCatalogExecutionReport {
                outcomes: entries
                    .into_iter()
                    .map(|entry| {
                        reject_catalog_entry(
                            &entry.plugin_id,
                            ProductionAdmissionRejection::ClockUnavailable,
                        )
                    })
                    .collect(),
                cleanup_failed: false,
            };
        }
    };
    let trust_root = match gate.available_trust_root() {
        Ok(key) => key,
        Err(rejection) => {
            return PluginCatalogExecutionReport {
                outcomes: entries
                    .into_iter()
                    .map(|entry| reject_catalog_entry(&entry.plugin_id, rejection.clone()))
                    .collect(),
                cleanup_failed: false,
            };
        }
    };
    let mut outcomes = Vec::new();
    let mut pool = None;
    let mut manager = None;
    for (index, entry) in entries.into_iter().enumerate() {
        let validated = match ValidatedProductionAdmission::validate_catalog_entry(
            &entry,
            &trust_root,
            now_epoch,
        ) {
            Ok(validated) => validated,
            Err(rejection) => {
                outcomes.push(reject_catalog_entry(&entry.plugin_id, rejection));
                continue;
            }
        };
        if manager.is_none() {
            manager = match super::LinuxCgroupV2::discover() {
                Ok(value) => Some(value),
                Err(_) => {
                    outcomes.push(reject_catalog_entry(
                        &entry.plugin_id,
                        ProductionAdmissionRejection::SpawnFailed,
                    ));
                    continue;
                }
            };
        }
        if pool.is_none() {
            let identity = super::WorkerCgroupIdentity::new(
                "catalog/pool",
                "catalog-session",
                "catalog-workspace",
                "catalog-run",
                500,
            );
            pool = manager
                .as_ref()
                .and_then(|manager| manager.prepare_worker_pool(identity).ok());
        }
        let Some(pool_lease) = pool.as_ref() else {
            outcomes.push(reject_catalog_entry(
                &entry.plugin_id,
                ProductionAdmissionRejection::SpawnFailed,
            ));
            continue;
        };
        match execute_valid_catalog_entry(
            &entry,
            validated,
            pool_lease,
            entrypoint,
            600 + index as u64,
        ) {
            Ok(results) => {
                emit_admission_decision(&entry.plugin_id, "allow", "executed");
                outcomes.push(PluginCatalogOutcome::Executed {
                    plugin_id: entry.plugin_id,
                    results,
                });
            }
            Err(rejection) => outcomes.push(reject_catalog_entry(&entry.plugin_id, rejection)),
        }
    }
    let cleanup_failed = if let Some(mut pool_lease) = pool {
        pool_lease.cleanup().is_err()
    } else {
        false
    };
    PluginCatalogExecutionReport {
        outcomes,
        cleanup_failed,
    }
}

#[cfg(not(target_os = "linux"))]
pub fn execute_plugin_catalog(
    source: &mut dyn modus_plugin_execution_protocol::plugin_catalog::PluginCatalogSource,
    gate: &ProductionAdmissionGate,
    _entrypoint: &str,
) -> PluginCatalogExecutionReport {
    let rejection = ProductionAdmissionRejection::PlatformIncomplete(
        LinuxHostPlatformAssessment::assess_uncached().missing_controls(),
    );
    let _ = gate;
    PluginCatalogExecutionReport {
        outcomes: source
            .entries()
            .into_iter()
            .map(|entry| reject_catalog_entry(&entry.plugin_id, rejection.clone()))
            .collect(),
        cleanup_failed: false,
    }
}
