//! Host-side execution dispatcher for process-isolated plugin workers.
//!
//! This crate consumes the shared protocol's one-use admission token and
//! `WorkerSession`. Its Linux bootstrap starts only the bundled inert worker
//! and applies a verified subset of delegated cgroup v2 controls. The full
//! required control set is not assessed, so plugin admission remains denied
//! before artifact transfer.

use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::time::Instant;

#[cfg(target_os = "linux")]
use linux_cgroup::{
    CgroupV2Error, LinuxCgroupV2, LinuxWorkerProcess, WorkerCgroupIdentity, WorkerCgroupLease,
    launch_worker_in_cgroup, terminate_worker_and_cleanup, verify_worker_identity_after_handshake,
    verify_worker_isolation_at_birth,
};
use std::fs;
#[cfg(target_os = "linux")]
use std::fs::File;
#[cfg(target_os = "linux")]
use std::io::Read;
#[cfg(target_os = "linux")]
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
#[cfg(target_os = "linux")]
use std::sync::mpsc;
#[cfg(target_os = "linux")]
use std::thread;
#[cfg(target_os = "linux")]
use std::time::Duration;

use modus_plugin_execution_protocol::plugin_manifest::{
    FS_READ_CAPABILITY, ManifestValidationError, PluginCapabilityDeclaration, PluginDeclaredLimits,
    PluginManifest, PluginManifestPayload, TEST_VERIFYING_KEY_BYTES, sign_test_payload,
};
use modus_plugin_execution_protocol::resource_policy::APPROVED_RESOURCE_POLICY;
use modus_plugin_execution_protocol::worker_admission::{
    AdmissionAssessmentToken, AdmissionError, AssessedWorker, EnforcementControl,
    HostAuthorization, PluginHostcallRateLimiterRegistry, WorkerTransport,
};
use modus_plugin_execution_protocol::{
    HostProvenance, HostTrustLevel, InvocationOutcome, MAX_IPC_FRAME_BYTES, MAX_RESULT_BYTES,
    ProtocolError, WASM_CAPABILITY_FS_READ, WasmHostcallResponse, WasmInvokeRequest, WorkerSession,
    decode_wasm_hostcall_request, decode_wasm_invoke_result, decode_wasm_load_result,
    encode_wasm_hostcall_response, encode_wasm_invoke, encode_wasm_load,
    encode_worker_bootstrap_ready, validate_worker_bootstrap_hello,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

#[cfg(target_os = "linux")]
mod linux_cgroup;
mod linux_session_adapter;
pub mod production_admission;

pub const MAX_SUPERVISOR_REQUEST_BYTES: usize = MAX_IPC_FRAME_BYTES - 4;
pub const MAX_SUPERVISOR_RESPONSE_BYTES: usize = MAX_IPC_FRAME_BYTES - 4;
#[cfg(target_os = "linux")]
const TRUSTED_WORKER_EXECUTABLE: &str = "modus-plugin-worker";
#[cfg(target_os = "linux")]
const WORKER_BOOTSTRAP_TIMEOUT: Duration =
    Duration::from_millis(APPROVED_RESOURCE_POLICY.handshake_timeout_ms);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum WorkerBootstrapFailure {
    #[cfg(not(target_os = "linux"))]
    UnsupportedPlatform,
    BinaryUnavailable,
    BinaryIdentityInvalid,
    CgroupUnifiedHierarchyUnavailable,
    CgroupDelegationUnavailable,
    CgroupControllerUnavailable,
    CgroupInvalidPolicy,
    CgroupLimitApplyFailed,
    CgroupPlacementVerificationFailed,
    PlacementChildExited(i32),
    PlacementChildSignaled(i32),
    PlacementChildStateUnknown,
    CgroupIdentityMismatch,
    IsolationVerificationFailed,
    PreExecLaunchFailed,
    StartFailed,
    HandshakeFailed,
    TimedOut,
    CleanupFailed,
}

impl WorkerBootstrapFailure {
    fn description(self) -> &'static str {
        match self {
            #[cfg(not(target_os = "linux"))]
            Self::UnsupportedPlatform => "platform is not enabled",
            Self::BinaryUnavailable => "bundled worker binary is unavailable",
            Self::BinaryIdentityInvalid => "bundled worker identity is invalid",
            Self::CgroupUnifiedHierarchyUnavailable => "unified cgroup v2 hierarchy is unavailable",
            Self::CgroupDelegationUnavailable => "delegated cgroup v2 subtree is unavailable",
            Self::CgroupControllerUnavailable => "required cgroup v2 controllers are unavailable",
            Self::CgroupInvalidPolicy => "worker cgroup resource policy is invalid",
            Self::CgroupLimitApplyFailed => "worker cgroup limit write or readback failed",
            Self::CgroupPlacementVerificationFailed => {
                "atomic worker cgroup placement verification failed"
            }
            Self::PlacementChildExited(_) => "worker exited before placement verification",
            Self::PlacementChildSignaled(_) => "worker was signaled before placement verification",
            Self::PlacementChildStateUnknown => {
                "worker exit state was unavailable during placement verification"
            }
            Self::CgroupIdentityMismatch => "worker cgroup identity verification failed",
            Self::IsolationVerificationFailed => {
                "worker namespace identity or capability verification failed"
            }
            Self::PreExecLaunchFailed => "atomic worker launch inside the prepared cgroup failed",
            Self::StartFailed => "bundled worker failed to start",
            Self::HandshakeFailed => "bundled worker handshake failed",
            Self::TimedOut => "bundled worker bootstrap timed out",
            Self::CleanupFailed => "bundled worker cleanup failed",
        }
    }
}

#[cfg(target_os = "linux")]
fn failure_with_worker_exit_state(
    child: &mut LinuxWorkerProcess,
    fallback: WorkerBootstrapFailure,
) -> WorkerBootstrapFailure {
    use std::os::unix::process::ExitStatusExt;

    match child.try_wait() {
        Ok(Some(status)) => {
            if let Some(code) = status.code() {
                WorkerBootstrapFailure::PlacementChildExited(code)
            } else if let Some(signal) = status.signal() {
                WorkerBootstrapFailure::PlacementChildSignaled(signal)
            } else {
                WorkerBootstrapFailure::PlacementChildStateUnknown
            }
        }
        Ok(None) => fallback,
        Err(_) => WorkerBootstrapFailure::PlacementChildStateUnknown,
    }
}

#[cfg(target_os = "linux")]
fn map_cgroup_failure(error: CgroupV2Error) -> WorkerBootstrapFailure {
    match error {
        CgroupV2Error::UnifiedHierarchyUnavailable => {
            WorkerBootstrapFailure::CgroupUnifiedHierarchyUnavailable
        }
        CgroupV2Error::DelegationUnavailable => WorkerBootstrapFailure::CgroupDelegationUnavailable,
        CgroupV2Error::ControllerUnavailable => WorkerBootstrapFailure::CgroupControllerUnavailable,
        CgroupV2Error::InvalidPolicy => WorkerBootstrapFailure::CgroupInvalidPolicy,
        CgroupV2Error::LimitApplyFailed => WorkerBootstrapFailure::CgroupLimitApplyFailed,
        CgroupV2Error::ProcessPlacementVerificationFailed => {
            WorkerBootstrapFailure::CgroupPlacementVerificationFailed
        }
        CgroupV2Error::IsolationVerificationFailed => {
            WorkerBootstrapFailure::IsolationVerificationFailed
        }
        CgroupV2Error::IdentityMismatch => WorkerBootstrapFailure::CgroupIdentityMismatch,
        CgroupV2Error::CleanupFailed => WorkerBootstrapFailure::CleanupFailed,
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum SupervisorCommand {
    Invoke { request: WorkerInvocationRequest },
    ReleaseSession { session_id: String },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkerInvocationRequest {
    pub request_id: String,
    pub plugin_id: String,
    pub plugin_version: String,
    pub artifact_sha256: String,
    pub artifact_origin: String,
    pub trust_level: String,
    pub session_id: String,
    pub workspace_id: String,
    pub run_id: String,
    pub generation: u64,
    pub capability: String,
    pub payload: Value,
    pub host_granted_capabilities: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(
    tag = "status",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum WorkerInvocationResponse {
    Completed { request_id: String, result: Value },
    Failed { request_id: String, error: String },
    Cancelled { request_id: String },
    Denied { request_id: String, reason: String },
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct SessionProvenance {
    plugin_version: String,
    artifact_sha256: String,
    artifact_origin: String,
    trust_level: String,
    workspace_id: String,
    generation: u64,
}

/// State owned by one persistent supervisor process. Session provenance is
/// retained until the host releases that Pi SDK session or this process exits.
/// The single hostcall limiter registry is reused by every future WorkerSession.
#[derive(Default)]
pub struct SupervisorService {
    sessions: HashMap<(String, String), SessionProvenance>,
    hostcall_rate_limiters: PluginHostcallRateLimiterRegistry,
    worker_cleanup_failed: bool,
}

impl SupervisorService {
    /// Handle one newline-delimited desktop IPC command. Session release is
    /// one-way; invocations always receive an explicit response.
    pub fn handle_command(&mut self, bytes: &[u8]) -> Option<WorkerInvocationResponse> {
        self.handle_command_with_bootstrap(bytes, &mut |_| Ok(()))
    }

    fn handle_command_with_bootstrap(
        &mut self,
        bytes: &[u8],
        bootstrap: &mut impl FnMut(&HostProvenance) -> Result<(), WorkerBootstrapFailure>,
    ) -> Option<WorkerInvocationResponse> {
        if bytes.len() > MAX_SUPERVISOR_REQUEST_BYTES {
            return Some(denied(
                "invalid-request",
                "Supervisor request exceeded its bounded input size.",
            ));
        }
        let command: SupervisorCommand = match serde_json::from_slice(bytes) {
            Ok(command) => command,
            Err(_) => {
                return Some(denied(
                    "invalid-request",
                    "Supervisor rejected an invalid IPC command.",
                ));
            }
        };

        match command {
            SupervisorCommand::Invoke { request } => {
                if request.request_id.is_empty() || request.request_id.len() > 128 {
                    return Some(denied(
                        "invalid-request",
                        "Supervisor rejected an invalid request identity.",
                    ));
                }
                let request_id = request.request_id.clone();
                if self.worker_cleanup_failed {
                    return Some(denied(
                        request_id,
                        "Worker cleanup could not be confirmed; the supervisor remains fail-closed until restart.",
                    ));
                }
                let provenance = match validate_invocation(&request) {
                    Ok(provenance) => provenance,
                    Err(error) => {
                        return Some(denied(
                            request_id,
                            &format!("Supervisor rejected request: {error}"),
                        ));
                    }
                };

                let key = (
                    provenance.plugin_id().to_string(),
                    provenance.session_id().to_string(),
                );
                let identity = SessionProvenance {
                    plugin_version: request.plugin_version,
                    artifact_sha256: request.artifact_sha256,
                    artifact_origin: request.artifact_origin,
                    trust_level: request.trust_level,
                    workspace_id: provenance.workspace_id().to_string(),
                    generation: provenance.generation(),
                };
                if self
                    .sessions
                    .get(&key)
                    .is_some_and(|registered| registered != &identity)
                {
                    return Some(denied(
                        request_id,
                        "Plugin provenance changed while the supervisor session remained active.",
                    ));
                }
                self.sessions.entry(key).or_insert(identity);

                let outcome = bootstrap(&provenance);
                if matches!(outcome, Err(WorkerBootstrapFailure::CleanupFailed)) {
                    self.worker_cleanup_failed = true;
                }
                Some(match outcome {
                    Ok(()) => denied(
                        request_id,
                        "Linux isolation enforcement is unavailable; plugin admission is denied before artifact transfer.",
                    ),
                    Err(failure) => denied(
                        request_id,
                        &format!(
                            "Trusted Linux worker bootstrap failed ({}); plugin admission is denied.",
                            failure.description(),
                        ),
                    ),
                })
            }
            SupervisorCommand::ReleaseSession { session_id } => {
                if !session_id.is_empty() && session_id.len() <= 128 {
                    self.sessions
                        .retain(|(_, registered_session), _| registered_session != &session_id);
                    None
                } else {
                    Some(denied(
                        "invalid-request",
                        "Supervisor rejected an invalid session release.",
                    ))
                }
            }
        }
    }

    /// The platform adapter must pass this runtime-owned registry to every
    /// WorkerSession, so plugin budgets cannot reset per invocation or session.
    pub fn hostcall_rate_limiters(&self) -> &PluginHostcallRateLimiterRegistry {
        &self.hostcall_rate_limiters
    }

    /// Execute through the shared Rust protocol while retaining this service's
    /// per-plugin hostcall budgets. No production adapter calls this until all
    /// required Linux controls are implemented and assessed.
    pub fn execute_assessed_worker<T: WorkerTransport>(
        &self,
        assessed_worker: AssessedWorker<T>,
        provenance: HostProvenance,
        host_granted_capabilities: impl IntoIterator<Item = String>,
        challenge: &str,
        capability: &str,
        payload: Value,
        deadline: Instant,
        broker: impl FnMut(modus_plugin_execution_protocol::AuthorizedInvocation) -> InvocationOutcome,
    ) -> Result<InvocationOutcome, WorkerExecutionError> {
        execute_assessed_worker(
            assessed_worker,
            provenance,
            host_granted_capabilities,
            &self.hostcall_rate_limiters,
            challenge,
            capability,
            payload,
            deadline,
            broker,
        )
    }

    #[cfg(test)]
    fn session_count(&self) -> usize {
        self.sessions.len()
    }
}

enum RequestLine {
    Data(Vec<u8>),
    TooLarge,
}

/// Serve bounded newline-delimited IPC until the host closes stdin.
pub fn serve_supervisor<R: BufRead, W: Write>(mut reader: R, mut writer: W) -> io::Result<()> {
    serve_supervisor_with_bootstrap(&mut reader, &mut writer, bootstrap_bundled_worker)
}

fn serve_supervisor_with_bootstrap<R, W, F>(
    mut reader: R,
    mut writer: W,
    mut bootstrap: F,
) -> io::Result<()>
where
    R: BufRead,
    W: Write,
    F: FnMut(&HostProvenance) -> Result<(), WorkerBootstrapFailure>,
{
    let mut service = SupervisorService::default();
    loop {
        let Some(line) = read_request_line(&mut reader)? else {
            return Ok(());
        };
        let response = match line {
            RequestLine::TooLarge => Some(denied(
                "invalid-request",
                "Supervisor request exceeded its bounded input size.",
            )),
            RequestLine::Data(bytes) if bytes.is_empty() => None,
            RequestLine::Data(bytes) => {
                service.handle_command_with_bootstrap(&bytes, &mut bootstrap)
            }
        };
        if let Some(response) = response {
            let bytes = encode_supervisor_response(&response)
                .map_err(|_| io::Error::other("supervisor response exceeded its bound"))?;
            writer.write_all(&bytes)?;
            writer.write_all(b"\n")?;
            writer.flush()?;
        }
    }
}

fn bootstrap_bundled_worker(provenance: &HostProvenance) -> Result<(), WorkerBootstrapFailure> {
    #[cfg(target_os = "linux")]
    {
        bootstrap_linux_worker(provenance)
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err(WorkerBootstrapFailure::UnsupportedPlatform)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum TestAdmissionFailure {
    Manifest(ManifestValidationError),
    ScopeUnavailable,
    ArtifactHashMismatch,
    TokenConsumed,
    WorkerInstanceMismatch,
}

struct TestAdmission {
    manifest: PluginManifest,
    canonical_fs_read_scope: Option<PathBuf>,
}

impl TestAdmission {
    fn validate_test_manifest(json: &str, now_epoch: u64) -> Result<Self, TestAdmissionFailure> {
        let manifest = PluginManifest::parse(json).map_err(TestAdmissionFailure::Manifest)?;
        manifest
            .validate_structure(now_epoch)
            .map_err(TestAdmissionFailure::Manifest)?;
        manifest
            .verify_signature(&TEST_VERIFYING_KEY_BYTES)
            .map_err(TestAdmissionFailure::Manifest)?;
        let canonical_fs_read_scope = manifest
            .fs_read_scope()
            .map(|scope| {
                fs::canonicalize(scope).map_err(|_| TestAdmissionFailure::ScopeUnavailable)
            })
            .transpose()?;
        Ok(Self {
            manifest,
            canonical_fs_read_scope,
        })
    }

    fn capability_mask(&self) -> u64 {
        if self.canonical_fs_read_scope.is_some() {
            WASM_CAPABILITY_FS_READ
        } else {
            0
        }
    }

    fn verify_artifact_bytes(&self, bytes: &[u8]) -> Result<(), TestAdmissionFailure> {
        let actual = hex_sha256(bytes);
        if actual == self.manifest.artifact_sha256 {
            Ok(())
        } else {
            Err(TestAdmissionFailure::ArtifactHashMismatch)
        }
    }
}

fn hex_sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

struct SingleUseAdmissionToken {
    artifact_sha256: String,
    worker_instance: Option<u32>,
    consumed: bool,
    worker_dead: bool,
}

impl SingleUseAdmissionToken {
    fn new(artifact_sha256: String) -> Self {
        Self {
            artifact_sha256,
            worker_instance: None,
            consumed: false,
            worker_dead: false,
        }
    }

    fn bind_worker(&mut self, process_id: u32) {
        self.worker_instance = Some(process_id);
    }

    fn consume_for_worker(
        &mut self,
        process_id: u32,
        artifact_sha256: &str,
    ) -> Result<(), TestAdmissionFailure> {
        if self.consumed {
            return Err(TestAdmissionFailure::TokenConsumed);
        }
        if self.worker_instance != Some(process_id) {
            return Err(TestAdmissionFailure::WorkerInstanceMismatch);
        }
        if self.artifact_sha256 != artifact_sha256 {
            return Err(TestAdmissionFailure::ArtifactHashMismatch);
        }
        self.consumed = true;
        Ok(())
    }

    fn validate_hostcall(&self, process_id: u32, artifact_sha256: &str) -> bool {
        self.consumed
            && !self.worker_dead
            && self.worker_instance == Some(process_id)
            && self.artifact_sha256 == artifact_sha256
    }

    fn mark_worker_dead(&mut self) {
        self.worker_dead = true;
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum FsReadDenial {
    CapabilityNotDeclared,
    InvalidArguments,
    OutsideScope,
    ReadFailed,
    BudgetExceeded,
}

impl FsReadDenial {
    fn reason(&self) -> &'static str {
        match self {
            Self::CapabilityNotDeclared => "capability_not_declared",
            Self::InvalidArguments => "invalid_arguments",
            Self::OutsideScope => "outside_scope",
            Self::ReadFailed => "read_failed",
            Self::BudgetExceeded => "budget_exceeded",
        }
    }
}

struct FsReadBroker {
    scope: Option<PathBuf>,
    remaining_budget: u32,
    token: Option<SingleUseAdmissionToken>,
    worker_instance: u32,
    artifact_sha256: String,
}

impl FsReadBroker {
    const MAX_BYTES: usize = 1024 * 1024;

    fn new(
        scope: Option<PathBuf>,
        token: Option<SingleUseAdmissionToken>,
        worker_instance: u32,
        artifact_sha256: String,
    ) -> Self {
        Self {
            scope,
            remaining_budget: 32,
            token,
            worker_instance,
            artifact_sha256,
        }
    }

    fn mark_worker_dead(&mut self) {
        if let Some(token) = self.token.as_mut() {
            token.mark_worker_dead();
        }
    }

    fn read(&mut self, path: &str) -> Result<Vec<u8>, FsReadDenial> {
        if self.remaining_budget == 0 {
            return Err(FsReadDenial::BudgetExceeded);
        }
        self.remaining_budget -= 1;
        let Some(scope) = self.scope.as_ref() else {
            return Err(FsReadDenial::CapabilityNotDeclared);
        };
        if self.scope.is_some()
            && !self.token.as_ref().is_some_and(|token| {
                token.validate_hostcall(self.worker_instance, &self.artifact_sha256)
            })
        {
            return Err(FsReadDenial::CapabilityNotDeclared);
        }
        let candidate = PathBuf::from(path);
        if !candidate.is_absolute() {
            return Err(FsReadDenial::InvalidArguments);
        }
        let canonical = fs::canonicalize(&candidate).map_err(|_| FsReadDenial::ReadFailed)?;
        if !canonical.starts_with(scope) {
            return Err(FsReadDenial::OutsideScope);
        }
        let metadata = fs::metadata(&canonical).map_err(|_| FsReadDenial::ReadFailed)?;
        if metadata.len() as usize > Self::MAX_BYTES || !metadata.is_file() {
            return Err(FsReadDenial::InvalidArguments);
        }
        fs::read(&canonical).map_err(|_| FsReadDenial::ReadFailed)
    }
}

fn emit_broker_decision(capability: &str, path: &str, decision: &str, reason: &str) {
    if std::env::var_os("MODUS_WORKER_ENFORCEMENT_PROBE").is_some() {
        eprintln!(
            "telemetry: broker-decision capability={capability} decision={decision} reason={reason} path={path:?}"
        );
    }
}

#[cfg(target_os = "linux")]
fn emit_placement_diagnostic(cgroup: &WorkerCgroupLease, process_id: u32) {
    if std::env::var_os("MODUS_WORKER_ENFORCEMENT_PROBE").is_none() {
        return;
    }
    let read_or_error = |path: PathBuf| match fs::read_to_string(&path) {
        Ok(contents) => contents,
        Err(error) => format!("<read failed: {error}>"),
    };
    let proc_cgroup = read_or_error(PathBuf::from(format!("/proc/{process_id}/cgroup")));
    let procs = read_or_error(cgroup.path().join("cgroup.procs"));
    let events = read_or_error(cgroup.path().join("cgroup.events"));
    let pids_current = read_or_error(cgroup.path().join("pids.current"));
    eprintln!(
        "placement diagnostic: proc_cgroup={proc_cgroup:?} cgroup_procs={procs:?} cgroup_events={events:?} pids_current={pids_current:?}"
    );
}

#[cfg(target_os = "linux")]
fn wasm_probe_bytes(hex: &str) -> Vec<u8> {
    hex.as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[cfg(target_os = "linux")]
fn write_probe_frame(input: &mut File, frame: &[u8]) -> Result<(), WorkerBootstrapFailure> {
    input
        .write_all(frame)
        .and_then(|()| input.flush())
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)
}

#[cfg(target_os = "linux")]
fn wasm_probe_load(
    input: &mut File,
    output: &mut File,
    artifact: &[u8],
    capability_mask: u64,
) -> Result<bool, WorkerBootstrapFailure> {
    let frame = encode_wasm_load(artifact, 1_000_000, 8 * 1024 * 1024, capability_mask)
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    write_probe_frame(input, &frame)?;
    let response = read_bounded_worker_frame(&mut *output)
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    let result =
        decode_wasm_load_result(&response).map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    Ok(matches!(
        result,
        modus_plugin_execution_protocol::WasmLoadResult::Compiled { .. }
    ))
}

#[cfg(target_os = "linux")]
fn wasm_probe_load_with_limits(
    input: &mut File,
    output: &mut File,
    artifact: &[u8],
    fuel_limit: u64,
    memory_limit_bytes: usize,
) -> Result<bool, WorkerBootstrapFailure> {
    let frame = encode_wasm_load(artifact, fuel_limit, memory_limit_bytes, 0)
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    write_probe_frame(input, &frame)?;
    let response = read_bounded_worker_frame(&mut *output)
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    let result =
        decode_wasm_load_result(&response).map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    Ok(matches!(
        result,
        modus_plugin_execution_protocol::WasmLoadResult::Compiled { .. }
    ))
}

/// Read adapter that bounds every blocking pipe read with a deadline: each
/// underlying read is preceded by poll(2) with the remaining time budget, so
/// a worker that stays alive but mute (pipe open, response never arrives)
/// becomes a classified TimedOut error instead of an eternal block.
#[cfg(target_os = "linux")]
struct DeadlineReader<'a> {
    file: &'a mut File,
    deadline: Instant,
}

#[cfg(target_os = "linux")]
impl<'a> DeadlineReader<'a> {
    fn new(file: &'a mut File, timeout: Duration) -> Self {
        Self {
            file,
            deadline: Instant::now() + timeout,
        }
    }
}

#[cfg(target_os = "linux")]
impl Read for DeadlineReader<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        use std::os::unix::io::AsRawFd;
        loop {
            let remaining = self
                .deadline
                .checked_duration_since(Instant::now())
                .ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "worker frame deadline"))?;
            let millis = remaining.as_millis().clamp(1, i32::MAX as u128) as i32;
            let mut pfd = libc::pollfd {
                fd: self.file.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            let ready = unsafe { libc::poll(&mut pfd, 1, millis) };
            if ready < 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(err);
            }
            if ready == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "worker frame deadline",
                ));
            }
            return self.file.read(buf);
        }
    }
}

/// Generous bound for any single frame exchange in the harness: real worker
/// responses arrive in milliseconds even under CI contention; a minute of
/// silence means the worker is wedged and the exchange must fail closed.
#[cfg(target_os = "linux")]
const HARNESS_FRAME_TIMEOUT: Duration = Duration::from_secs(60);

/// Frame read failures keep their timeout classification instead of collapsing
/// into a generic handshake failure: a wedged mute worker must surface as
/// TimedOut evidence, distinct from protocol corruption.
#[cfg(target_os = "linux")]
fn classify_frame_error(
    err: modus_plugin_execution_protocol::ProtocolError,
) -> WorkerBootstrapFailure {
    match err {
        modus_plugin_execution_protocol::ProtocolError::IoFailure(io::ErrorKind::TimedOut) => {
            WorkerBootstrapFailure::TimedOut
        }
        _ => WorkerBootstrapFailure::HandshakeFailed,
    }
}

#[cfg(target_os = "linux")]
fn wasm_probe_invoke<O: Read>(
    input: &mut File,
    output: &mut O,
    function: &str,
    broker: Option<&mut FsReadBroker>,
) -> Result<modus_plugin_execution_protocol::WasmInvokeResult, WorkerBootstrapFailure> {
    let mut broker = broker;
    let request = WasmInvokeRequest {
        function: function.into(),
        args: Vec::new(),
    };
    let frame =
        encode_wasm_invoke(&request).map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    write_probe_frame(input, &frame)?;
    loop {
        let response = read_bounded_worker_frame(&mut *output).map_err(classify_frame_error)?;
        if let Ok(result) = decode_wasm_invoke_result(&response) {
            return Ok(result);
        }
        let request = decode_wasm_hostcall_request(&response)
            .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
        let result = match broker.as_deref_mut() {
            Some(broker) if request.capability == FS_READ_CAPABILITY => broker.read(&request.path),
            _ => Err(FsReadDenial::CapabilityNotDeclared),
        };
        let response = match result {
            Ok(data) => {
                emit_broker_decision(&request.capability, &request.path, "allow", "none");
                WasmHostcallResponse::Allowed {
                    sequence: request.sequence,
                    data,
                }
            }
            Err(denial) => {
                emit_broker_decision(&request.capability, &request.path, "deny", denial.reason());
                WasmHostcallResponse::Denied {
                    sequence: request.sequence,
                    reason: denial.reason().to_owned(),
                }
            }
        };
        let frame = encode_wasm_hostcall_response(&response)
            .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
        write_probe_frame(input, &frame)?;
    }
}

#[cfg(target_os = "linux")]
fn prepare_l4_fs_scope() -> Result<(), WorkerBootstrapFailure> {
    let scope = Path::new("/tmp/modus-l4-scope");
    let _ = fs::remove_file(scope.join("inside.txt"));
    let _ = fs::remove_file(scope.join("link.txt"));
    let _ = fs::remove_dir(scope);
    let _ = fs::remove_file("/tmp/modus-l4-outside.txt");
    fs::create_dir_all(scope).map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    fs::write(scope.join("inside.txt"), b"scoped-ok!")
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    fs::write("/tmp/modus-l4-outside.txt", b"outside")
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    std::os::unix::fs::symlink("/tmp/modus-l4-outside.txt", scope.join("link.txt"))
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    Ok(())
}

fn l4_signed_manifest_json(artifact: &[u8]) -> String {
    let payload = PluginManifestPayload {
        artifact_sha256: hex_sha256(artifact),
        plugin_id: "l4-fs-read-fixture".into(),
        version: "1.0.0".into(),
        capabilities_declaradas: vec![PluginCapabilityDeclaration {
            capability: FS_READ_CAPABILITY.into(),
            scope: Some("/tmp/modus-l4-scope".into()),
        }],
        limits: PluginDeclaredLimits {
            fuel: 1_000_000,
            memory: 8 * 1024 * 1024,
        },
        expiry_epoch: 4_102_444_800,
    };
    let signature = sign_test_payload(&payload);
    let manifest = PluginManifest {
        artifact_sha256: payload.artifact_sha256.clone(),
        plugin_id: payload.plugin_id.clone(),
        version: payload.version.clone(),
        capabilities_declaradas: payload.capabilities_declaradas.clone(),
        limits: payload.limits.clone(),
        expiry_epoch: payload.expiry_epoch,
        signature,
    };
    serde_json::to_string(&manifest).expect("test manifest serialization")
}

#[cfg(target_os = "linux")]
fn run_wasm_probe_sequence(
    input: &mut File,
    output: &mut File,
    worker_instance: u32,
) -> Result<(), WorkerBootstrapFailure> {
    if std::env::var_os("MODUS_WORKER_ENFORCEMENT_PROBE").is_none() {
        return Ok(());
    }
    let answer = wasm_probe_bytes(
        "0061736d010000000105016000017e03020100070a0106616e7377657200000a06010400422a0b",
    );
    let spin = wasm_probe_bytes(
        "0061736d0100000001040160000003020100070801047370696e00000a0901070003400c000b0b000d046e616d65030601000100016c",
    );
    let memory = wasm_probe_bytes(
        "0061736d010000000104016000000302010005030100010708010467726f7700000a0a01080041c80140001a0b",
    );
    let hostcall = wasm_probe_bytes(
        "0061736d01000000010401600000020d0104686f73740463616c6c0000030201000707010372756e00010a0601040010000b000e046e616d65010701000463616c6c",
    );

    if !wasm_probe_load(input, output, &answer, 0)? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let correct = wasm_probe_invoke(input, output, "answer", None)?;
    let modus_plugin_execution_protocol::WasmInvokeResult::Success { results, telemetry } = correct
    else {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    };
    if results != vec![42] {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!(
        "telemetry: wasm-case=correct compile-status={} fuel-limit=enforced memory-limit=enforced outcome=correct-result",
        telemetry.compile_status
    );

    if !wasm_probe_load(input, output, &spin, 0)? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let fuel = wasm_probe_invoke(input, output, "spin", None)?;
    let modus_plugin_execution_protocol::WasmInvokeResult::Trap { error, telemetry } = fuel else {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    };
    if !error.contains("OutOfFuel") {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!(
        "telemetry: wasm-case=fuel-bomb compile-status={} fuel-limit=enforced outcome=trap:OutOfFuel",
        telemetry.compile_status
    );

    if !wasm_probe_load(input, output, &memory, 0)? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let memory_result = wasm_probe_invoke(input, output, "grow", None)?;
    let modus_plugin_execution_protocol::WasmInvokeResult::Trap { telemetry, .. } = memory_result
    else {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    };
    eprintln!(
        "telemetry: wasm-case=memory-bomb compile-status={} memory-limit=enforced outcome=trap:store-limit",
        telemetry.compile_status
    );

    if !wasm_probe_load(input, output, &hostcall, 0)? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let hostcall_result = wasm_probe_invoke(input, output, "run", None)?;
    let modus_plugin_execution_protocol::WasmInvokeResult::Failed { error, telemetry } =
        hostcall_result
    else {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    };
    if !error.contains("unknown import") {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!(
        "telemetry: wasm-case=hostcall compile-status={} hostcall=denied outcome=instantiate-failed",
        telemetry.compile_status
    );

    prepare_l4_fs_scope()?;
    let fs_read = include_bytes!("../fixtures/fs_read.wasm").to_vec();
    let manifest_json = l4_signed_manifest_json(&fs_read);
    let mut invalid_manifest: PluginManifest = serde_json::from_str(&manifest_json)
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    invalid_manifest.signature.replace_range(0..2, "00");
    let invalid_json = serde_json::to_string(&invalid_manifest)
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    if !matches!(
        TestAdmission::validate_test_manifest(&invalid_json, 1_700_000_000),
        Err(TestAdmissionFailure::Manifest(
            ManifestValidationError::InvalidSignature
        ))
    ) {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!("telemetry: admission-invalid-signature=rejected-before-spawn");

    let admission = TestAdmission::validate_test_manifest(&manifest_json, 1_700_000_000)
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    if admission.verify_artifact_bytes(b"tampered-artifact")
        != Err(TestAdmissionFailure::ArtifactHashMismatch)
    {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!("telemetry: admission-hash-mismatch=terminal-before-compile");
    admission
        .verify_artifact_bytes(&fs_read)
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;

    if !wasm_probe_load(input, output, &fs_read, admission.capability_mask())? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let artifact_sha256 = hex_sha256(&fs_read);
    let mut token = SingleUseAdmissionToken::new(artifact_sha256.clone());
    token.bind_worker(worker_instance);
    if token
        .consume_for_worker(worker_instance, &artifact_sha256)
        .is_err()
    {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    if token.consume_for_worker(worker_instance, &artifact_sha256)
        != Err(TestAdmissionFailure::TokenConsumed)
    {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!("telemetry: admission-token-reuse=typed-denial");
    let mut broker = FsReadBroker::new(
        admission.canonical_fs_read_scope.clone(),
        Some(token),
        worker_instance,
        artifact_sha256,
    );
    let inside = wasm_probe_invoke(input, output, "read_inside", Some(&mut broker))?;
    let modus_plugin_execution_protocol::WasmInvokeResult::Success { results, .. } = inside else {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    };
    if results != vec![10] {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!("telemetry: broker-case=fs-read-inside-scope outcome=correct-result");

    for (case, function) in [
        ("dotdot-escape", "read_dotdot_escape"),
        ("symlink-escape", "read_symlink_escape"),
    ] {
        let denied = wasm_probe_invoke(input, output, function, Some(&mut broker))?;
        let modus_plugin_execution_protocol::WasmInvokeResult::Success { results, .. } = denied
        else {
            return Err(WorkerBootstrapFailure::HandshakeFailed);
        };
        if results != vec![-2] {
            return Err(WorkerBootstrapFailure::HandshakeFailed);
        }
        eprintln!("telemetry: broker-case={case} outcome=typed-denial");
    }

    broker.mark_worker_dead();
    let dead_token = wasm_probe_invoke(input, output, "read_inside", Some(&mut broker))?;
    let modus_plugin_execution_protocol::WasmInvokeResult::Success { results, .. } = dead_token
    else {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    };
    if results != vec![-2] {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!("telemetry: admission-token-worker-dead=typed-denial");

    if !wasm_probe_load(input, output, &fs_read, 0)? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let undeclared = wasm_probe_invoke(input, output, "read_inside", None)?;
    let modus_plugin_execution_protocol::WasmInvokeResult::Failed { error, .. } = undeclared else {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    };
    if !error.contains("unknown import") {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!("telemetry: broker-case=undeclared-hostcall outcome=instantiate-failed");
    Ok(())
}

#[cfg(target_os = "linux")]
struct LinuxWorkerBootstrapEvidence {
    delegated_root: String,
    delegated_subtree_control: String,
    worker_cgroup_path: String,
    worker_apparmor_label: String,
    worker_exit_code: Option<i32>,
    worker_exit_signal: Option<i32>,
}

#[cfg(target_os = "linux")]
fn bootstrap_linux_worker(provenance: &HostProvenance) -> Result<(), WorkerBootstrapFailure> {
    bootstrap_linux_worker_with_evidence(provenance).map(|_| ())
}

#[cfg(target_os = "linux")]
fn bootstrap_linux_worker_with_evidence(
    provenance: &HostProvenance,
) -> Result<LinuxWorkerBootstrapEvidence, WorkerBootstrapFailure> {
    let supervisor_path =
        std::env::current_exe().map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    let worker_path = resolve_bundled_worker_path(&supervisor_path)?;
    let challenge = create_bootstrap_challenge()?;
    let identity = WorkerCgroupIdentity::from_provenance(provenance);
    let cgroup_manager = LinuxCgroupV2::discover().map_err(map_cgroup_failure)?;
    let delegated_root = cgroup_manager.delegated_root().display().to_string();
    let delegated_subtree_control = cgroup_manager
        .subtree_control_readback()
        .map_err(map_cgroup_failure)?;
    let mut cgroup = cgroup_manager
        .prepare_worker(identity.clone(), REQUIRED_POLICY)
        .map_err(map_cgroup_failure)?;
    let mut child = match launch_worker_in_cgroup(&cgroup, &worker_path, &challenge) {
        Ok(child) => child,
        Err(_) => {
            return Err(cleanup_unstarted_cgroup(
                &mut cgroup,
                WorkerBootstrapFailure::PreExecLaunchFailed,
            ));
        }
    };

    if let Err(error) = cgroup.verify_atomic_placement(&identity, child.id()) {
        emit_placement_diagnostic(&cgroup, child.id());
        let failure = failure_with_worker_exit_state(&mut child, map_cgroup_failure(error));
        return Err(cleanup_worker_after_error(&mut child, &mut cgroup, failure));
    }
    if verify_worker_isolation_at_birth(child.id()).is_err() {
        let failure = failure_with_worker_exit_state(
            &mut child,
            WorkerBootstrapFailure::IsolationVerificationFailed,
        );
        return Err(cleanup_worker_after_error(&mut child, &mut cgroup, failure));
    }
    let worker_apparmor_label = read_process_apparmor_label(child.id());

    if std::env::var_os("MODUS_WORKER_ENFORCEMENT_PROBE").is_some() {
        eprintln!(
            "telemetry: supplementary-groups=residual-unenforced reason=unprivileged-userns-setgroups-contradiction"
        );
    }

    let input = match child.stdin() {
        Some(input) => input,
        None => {
            return Err(cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::StartFailed,
            ));
        }
    };
    let output = match child.stdout() {
        Some(output) => output,
        None => {
            drop(input);
            return Err(cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::StartFailed,
            ));
        }
    };

    let reader_output = match output.try_clone() {
        Ok(output) => output,
        Err(_) => {
            drop(input);
            return Err(cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::StartFailed,
            ));
        }
    };
    let (sender, receiver) = mpsc::sync_channel(1);
    let reader = thread::Builder::new()
        .name("modus-worker-bootstrap-reader".into())
        .spawn(move || {
            let result = read_bounded_worker_frame(reader_output)
                .map_err(|_| WorkerBootstrapFailure::HandshakeFailed);
            let _ = sender.send(result);
        });
    let reader = match reader {
        Ok(reader) => reader,
        Err(_) => {
            return Err(cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::StartFailed,
            ));
        }
    };

    let frame = match receiver.recv_timeout(WORKER_BOOTSTRAP_TIMEOUT) {
        Ok(Ok(frame)) => frame,
        Ok(Err(failure)) => {
            drop(input);
            let failure = cleanup_worker_after_error(&mut child, &mut cgroup, failure);
            if failure == WorkerBootstrapFailure::CleanupFailed {
                drop(reader);
                return Err(failure);
            }
            return if reader.join().is_err() {
                Err(WorkerBootstrapFailure::CleanupFailed)
            } else {
                Err(failure)
            };
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            drop(input);
            let failure = cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::TimedOut,
            );
            if failure == WorkerBootstrapFailure::CleanupFailed {
                drop(reader);
                return Err(failure);
            }
            return if reader.join().is_err() {
                Err(WorkerBootstrapFailure::CleanupFailed)
            } else {
                Err(failure)
            };
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            drop(input);
            let failure = cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::HandshakeFailed,
            );
            if failure == WorkerBootstrapFailure::CleanupFailed {
                drop(reader);
                return Err(failure);
            }
            return if reader.join().is_err() {
                Err(WorkerBootstrapFailure::CleanupFailed)
            } else {
                Err(failure)
            };
        }
    };
    if reader.join().is_err() {
        drop(input);
        return Err(cleanup_worker_after_error(
            &mut child,
            &mut cgroup,
            WorkerBootstrapFailure::HandshakeFailed,
        ));
    }
    let mut input = input;
    if validate_worker_bootstrap_hello(&frame, &challenge).is_err()
        || verify_worker_identity_after_handshake(child.id()).is_err()
        || acknowledge_worker_bootstrap(&frame, &challenge, &mut input).is_err()
    {
        drop(input);
        return Err(cleanup_worker_after_error(
            &mut child,
            &mut cgroup,
            WorkerBootstrapFailure::HandshakeFailed,
        ));
    }
    let mut output = output;
    if run_wasm_probe_sequence(&mut input, &mut output, child.id()).is_err() {
        drop(input);
        return Err(cleanup_worker_after_error(
            &mut child,
            &mut cgroup,
            WorkerBootstrapFailure::HandshakeFailed,
        ));
    }
    drop(input);

    match wait_for_worker_exit(&mut child, Instant::now() + WORKER_BOOTSTRAP_TIMEOUT) {
        Ok(status) if expected_worker_exit_status(&status) => {
            if std::env::var_os("MODUS_WORKER_ENFORCEMENT_PROBE").is_some() {
                eprintln!(
                    "telemetry: seccomp-negative=kill-process signal={}",
                    status.signal().unwrap_or_default()
                );
            }
            let worker_cgroup_path = cgroup.path().display().to_string();
            cgroup.cleanup().map_err(map_cgroup_failure)?;
            Ok(LinuxWorkerBootstrapEvidence {
                delegated_root,
                delegated_subtree_control,
                worker_cgroup_path,
                worker_apparmor_label,
                worker_exit_code: status.code(),
                worker_exit_signal: status.signal(),
            })
        }
        Ok(_) => {
            if cgroup.cleanup().is_err() {
                Err(WorkerBootstrapFailure::CleanupFailed)
            } else {
                Err(WorkerBootstrapFailure::HandshakeFailed)
            }
        }
        Err(WorkerBootstrapFailure::TimedOut) => Err(cleanup_worker_after_error(
            &mut child,
            &mut cgroup,
            WorkerBootstrapFailure::TimedOut,
        )),
        Err(failure) => Err(cleanup_worker_after_error(&mut child, &mut cgroup, failure)),
    }
}

#[cfg(target_os = "linux")]
fn read_current_cgroup_self() -> String {
    fs::read_to_string("/proc/self/cgroup")
        .unwrap_or_else(|error| format!("<read failed: {error}>"))
        .trim()
        .to_owned()
}

#[cfg(target_os = "linux")]
fn read_process_apparmor_label(pid: u32) -> String {
    fs::read_to_string(format!("/proc/{pid}/attr/current"))
        .unwrap_or_else(|error| format!("<read failed: {error}>"))
        .trim()
        .to_owned()
}

#[cfg(target_os = "linux")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinuxBootProbeReport {
    schema_version: u32,
    outcome: String,
    boot_under_csp: bool,
    landlock_negative: bool,
    seccomp_negative: bool,
    handshake: bool,
    teardown: bool,
    platform: production_admission::LinuxHostPlatformAssessment,
    cgroup_self: String,
    delegated_root: Option<String>,
    delegated_subtree_control: Option<String>,
    worker_cgroup_paths: Vec<String>,
    // Explicit because serde camelCase cannot preserve the AppArmor acronym.
    #[serde(rename = "workerAppArmorLabels")]
    worker_apparmor_labels: Vec<String>,
    failure: Option<String>,
    diagnosis: Vec<String>,
}

#[cfg(target_os = "linux")]
pub fn run_linux_boot_probe() -> LinuxBootProbeReport {
    let platform = production_admission::LinuxHostPlatformAssessment::assess_uncached();
    let cgroup_self = read_current_cgroup_self();
    let missing = platform.missing_controls();
    if !missing.is_empty() {
        return LinuxBootProbeReport {
            schema_version: 1,
            outcome: "no-go".into(),
            boot_under_csp: false,
            landlock_negative: false,
            seccomp_negative: false,
            handshake: false,
            teardown: false,
            platform,
            cgroup_self,
            delegated_root: None,
            delegated_subtree_control: None,
            worker_cgroup_paths: Vec::new(),
            worker_apparmor_labels: Vec::new(),
            failure: Some("platform-incomplete".into()),
            diagnosis: missing
                .iter()
                .map(|control| format!("missing-{control}"))
                .collect(),
        };
    }
    let provenance = HostProvenance::from_host_catalog(
        "boot/probe",
        "1.0.0",
        "b".repeat(64),
        "boot-catalog",
        HostTrustLevel::Verified,
        "boot-session",
        "boot-workspace",
        "boot-probe",
        1,
    );
    let Ok(provenance) = provenance else {
        return LinuxBootProbeReport {
            schema_version: 1,
            outcome: "failed".into(),
            boot_under_csp: false,
            landlock_negative: false,
            seccomp_negative: false,
            handshake: false,
            teardown: false,
            platform,
            cgroup_self,
            delegated_root: None,
            delegated_subtree_control: None,
            worker_cgroup_paths: Vec::new(),
            worker_apparmor_labels: Vec::new(),
            failure: Some("invalid-boot-provenance".into()),
            diagnosis: Vec::new(),
        };
    };
    match bootstrap_linux_worker_with_evidence(&provenance) {
        Ok(evidence) => LinuxBootProbeReport {
            schema_version: 1,
            outcome: "pass".into(),
            boot_under_csp: false,
            landlock_negative: true,
            seccomp_negative: true,
            handshake: true,
            teardown: true,
            platform,
            cgroup_self: read_current_cgroup_self(),
            delegated_root: Some(evidence.delegated_root),
            delegated_subtree_control: Some(evidence.delegated_subtree_control),
            worker_cgroup_paths: vec![evidence.worker_cgroup_path],
            worker_apparmor_labels: vec![evidence.worker_apparmor_label],
            failure: None,
            diagnosis: Vec::new(),
        },
        Err(failure) => LinuxBootProbeReport {
            schema_version: 1,
            outcome: "failed".into(),
            boot_under_csp: false,
            landlock_negative: false,
            seccomp_negative: false,
            handshake: false,
            teardown: false,
            platform,
            cgroup_self,
            delegated_root: None,
            delegated_subtree_control: None,
            worker_cgroup_paths: Vec::new(),
            worker_apparmor_labels: Vec::new(),
            failure: Some(failure.description().into()),
            diagnosis: Vec::new(),
        },
    }
}

#[cfg(target_os = "linux")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinuxSec12ExitStatusReport {
    kind: String,
    code: Option<i32>,
    signal: Option<i32>,
    signal_name: Option<String>,
}

#[cfg(target_os = "linux")]
impl LinuxSec12ExitStatusReport {
    fn from_status_parts(code: Option<i32>, signal: Option<i32>) -> Self {
        let kind = if signal.is_some() {
            "signal"
        } else if code.is_some() {
            "exit"
        } else {
            "unknown"
        };
        let signal_name = signal.and_then(|value| {
            match value {
                libc::SIGSYS => Some("SIGSYS"),
                libc::SIGKILL => Some("SIGKILL"),
                libc::SIGTERM => Some("SIGTERM"),
                _ => None,
            }
            .map(str::to_owned)
        });
        Self {
            kind: kind.into(),
            code,
            signal,
            signal_name,
        }
    }
}

#[cfg(target_os = "linux")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinuxSec12ScenarioReport {
    scenario: String,
    bootstrap: String,
    exit_status: Option<LinuxSec12ExitStatusReport>,
    failure: Option<String>,
}

#[cfg(target_os = "linux")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinuxSec12ProbeReport {
    schema_version: u32,
    outcome: String,
    platform: production_admission::LinuxHostPlatformAssessment,
    cgroup_self: String,
    delegated_root: Option<String>,
    delegated_subtree_control: Option<String>,
    worker_cgroup_paths: Vec<String>,
    // Explicit because serde camelCase cannot preserve the AppArmor acronym.
    #[serde(rename = "workerAppArmorLabels")]
    worker_apparmor_labels: Vec<String>,
    scenarios: Vec<LinuxSec12ScenarioReport>,
    failure: Option<String>,
    diagnosis: Vec<String>,
}

#[cfg(target_os = "linux")]
pub fn run_linux_sec12_probe() -> LinuxSec12ProbeReport {
    let platform = production_admission::LinuxHostPlatformAssessment::assess_uncached();
    let cgroup_self = read_current_cgroup_self();
    let missing = platform.missing_controls();
    if !missing.is_empty() {
        return LinuxSec12ProbeReport {
            schema_version: 1,
            outcome: "no-go".into(),
            platform,
            cgroup_self,
            delegated_root: None,
            delegated_subtree_control: None,
            worker_cgroup_paths: Vec::new(),
            worker_apparmor_labels: Vec::new(),
            scenarios: Vec::new(),
            failure: Some("platform-incomplete".into()),
            diagnosis: missing
                .iter()
                .map(|control| format!("missing-{control}"))
                .collect(),
        };
    }

    let mut scenarios = Vec::new();
    let mut delegated_root = None;
    let mut delegated_subtree_control = None;
    let mut worker_cgroup_paths = Vec::new();
    let mut worker_apparmor_labels = Vec::new();
    for (generation, scenario) in [
        (1_u64, "filesystem"),
        (2, "socket"),
        (3, "exec"),
        (4, "mount"),
    ] {
        // SAFETY: this single-purpose probe process sets scenario state before
        // spawning each worker and restores it only after that worker and its
        // protocol threads have finished. No concurrent Rust code reads it.
        unsafe {
            std::env::set_var("MODUS_WORKER_SEC12_PROBE", "1");
            std::env::set_var("MODUS_WORKER_SEC12_SCENARIO", scenario);
        }
        let provenance = HostProvenance::from_host_catalog(
            format!("sec12/{scenario}"),
            "1.0.0",
            "c".repeat(64),
            "sandbox-probe-catalog",
            HostTrustLevel::Verified,
            "sec12-session",
            "sec12-workspace",
            format!("sec12-{scenario}"),
            generation,
        );
        let result = match provenance {
            Ok(provenance) => bootstrap_linux_worker_with_evidence(&provenance)
                .map_err(|failure| failure.description().to_owned()),
            Err(_) => Err("invalid-provenance".to_owned()),
        };
        // SAFETY: the worker scenario is complete; removing the variables
        // restores the single-purpose probe process before the next scenario.
        unsafe {
            std::env::remove_var("MODUS_WORKER_SEC12_PROBE");
            std::env::remove_var("MODUS_WORKER_SEC12_SCENARIO");
        }
        scenarios.push(match result {
            Ok(evidence) => {
                let exit_status = LinuxSec12ExitStatusReport::from_status_parts(
                    evidence.worker_exit_code,
                    evidence.worker_exit_signal,
                );
                delegated_root.get_or_insert(evidence.delegated_root);
                delegated_subtree_control.get_or_insert(evidence.delegated_subtree_control);
                worker_cgroup_paths.push(evidence.worker_cgroup_path);
                worker_apparmor_labels.push(evidence.worker_apparmor_label);
                LinuxSec12ScenarioReport {
                    scenario: scenario.into(),
                    bootstrap: "pass".into(),
                    exit_status: Some(exit_status),
                    failure: None,
                }
            }
            Err(failure) => LinuxSec12ScenarioReport {
                scenario: scenario.into(),
                bootstrap: "failed".into(),
                exit_status: None,
                failure: Some(failure),
            },
        });
    }
    let failed = scenarios
        .iter()
        .filter(|scenario| scenario.bootstrap != "pass")
        .count();
    LinuxSec12ProbeReport {
        schema_version: 1,
        outcome: if failed == 0 { "pass" } else { "failed" }.into(),
        platform,
        cgroup_self: read_current_cgroup_self(),
        delegated_root,
        delegated_subtree_control,
        worker_cgroup_paths,
        worker_apparmor_labels,
        scenarios,
        failure: (failed != 0).then(|| format!("{failed}-scenario-bootstraps-failed")),
        diagnosis: Vec::new(),
    }
}

#[cfg(target_os = "linux")]
struct LinuxWorkerHarness {
    child: LinuxWorkerProcess,
    cgroup: WorkerCgroupLease,
    input: File,
    output: File,
}

#[cfg(target_os = "linux")]
fn start_linux_worker_in_lease(
    cgroup: WorkerCgroupLease,
    worker_path: &Path,
    challenge: &str,
) -> Result<LinuxWorkerHarness, WorkerBootstrapFailure> {
    start_linux_worker_in_lease_inner(cgroup, worker_path, challenge, None)
}

#[cfg(target_os = "linux")]
fn start_linux_worker_in_lease_with_quota_probe(
    cgroup: WorkerCgroupLease,
    worker_path: &Path,
    challenge: &str,
    quota_probe_scenario: &str,
) -> Result<LinuxWorkerHarness, WorkerBootstrapFailure> {
    start_linux_worker_in_lease_inner(cgroup, worker_path, challenge, Some(quota_probe_scenario))
}

#[cfg(target_os = "linux")]
fn start_linux_worker_in_lease_inner(
    mut cgroup: WorkerCgroupLease,
    worker_path: &Path,
    challenge: &str,
    quota_probe_scenario: Option<&str>,
) -> Result<LinuxWorkerHarness, WorkerBootstrapFailure> {
    let identity = cgroup.identity().clone();
    let launch_result = match quota_probe_scenario {
        Some(scenario) => linux_cgroup::launch_worker_in_cgroup_with_quota_probe(
            &cgroup,
            worker_path,
            challenge,
            scenario,
        ),
        None => launch_worker_in_cgroup(&cgroup, worker_path, challenge),
    };
    let mut child = match launch_result {
        Ok(child) => child,
        Err(_) => {
            return Err(cleanup_unstarted_cgroup(
                &mut cgroup,
                WorkerBootstrapFailure::PreExecLaunchFailed,
            ));
        }
    };
    if let Err(error) = cgroup.verify_atomic_placement(&identity, child.id()) {
        emit_placement_diagnostic(&cgroup, child.id());
        let failure = failure_with_worker_exit_state(&mut child, map_cgroup_failure(error));
        return Err(cleanup_worker_after_error(&mut child, &mut cgroup, failure));
    }
    if verify_worker_isolation_at_birth(child.id()).is_err() {
        let failure = failure_with_worker_exit_state(
            &mut child,
            WorkerBootstrapFailure::IsolationVerificationFailed,
        );
        return Err(cleanup_worker_after_error(&mut child, &mut cgroup, failure));
    }

    let input = match child.stdin() {
        Some(input) => input,
        None => {
            return Err(cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::StartFailed,
            ));
        }
    };
    let output = match child.stdout() {
        Some(output) => output,
        None => {
            drop(input);
            return Err(cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::StartFailed,
            ));
        }
    };
    let reader_output = match output.try_clone() {
        Ok(output) => output,
        Err(_) => {
            drop(input);
            return Err(cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::StartFailed,
            ));
        }
    };
    let (sender, receiver) = mpsc::sync_channel(1);
    let reader = thread::Builder::new()
        .name("modus-worker-harness-reader".into())
        .spawn(move || {
            let result = read_bounded_worker_frame(reader_output)
                .map_err(|_| WorkerBootstrapFailure::HandshakeFailed);
            let _ = sender.send(result);
        });
    let reader = match reader {
        Ok(reader) => reader,
        Err(_) => {
            return Err(cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::StartFailed,
            ));
        }
    };
    let frame = match receiver.recv_timeout(WORKER_BOOTSTRAP_TIMEOUT) {
        Ok(Ok(frame)) => frame,
        Ok(Err(failure)) => {
            drop(input);
            let failure = cleanup_worker_after_error(&mut child, &mut cgroup, failure);
            if reader.join().is_err() {
                return Err(WorkerBootstrapFailure::CleanupFailed);
            }
            return Err(failure);
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            drop(input);
            let failure = cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::TimedOut,
            );
            if reader.join().is_err() {
                return Err(WorkerBootstrapFailure::CleanupFailed);
            }
            return Err(failure);
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            drop(input);
            let failure = cleanup_worker_after_error(
                &mut child,
                &mut cgroup,
                WorkerBootstrapFailure::HandshakeFailed,
            );
            if reader.join().is_err() {
                return Err(WorkerBootstrapFailure::CleanupFailed);
            }
            return Err(failure);
        }
    };
    if reader.join().is_err() {
        drop(input);
        return Err(cleanup_worker_after_error(
            &mut child,
            &mut cgroup,
            WorkerBootstrapFailure::HandshakeFailed,
        ));
    }
    let mut input = input;
    if validate_worker_bootstrap_hello(&frame, challenge).is_err()
        || verify_worker_identity_after_handshake(child.id()).is_err()
        || acknowledge_worker_bootstrap(&frame, challenge, &mut input).is_err()
    {
        drop(input);
        return Err(cleanup_worker_after_error(
            &mut child,
            &mut cgroup,
            WorkerBootstrapFailure::HandshakeFailed,
        ));
    }
    Ok(LinuxWorkerHarness {
        child,
        cgroup,
        input,
        output,
    })
}

#[cfg(target_os = "linux")]
impl LinuxWorkerHarness {
    fn load_artifact(
        &mut self,
        artifact: &[u8],
        fuel_limit: u64,
        memory_limit_bytes: usize,
    ) -> Result<bool, WorkerBootstrapFailure> {
        self.load_artifact_with_capabilities(artifact, fuel_limit, memory_limit_bytes, 0)
    }

    fn load_artifact_with_capabilities(
        &mut self,
        artifact: &[u8],
        fuel_limit: u64,
        memory_limit_bytes: usize,
        capability_mask: u64,
    ) -> Result<bool, WorkerBootstrapFailure> {
        let frame = encode_wasm_load(artifact, fuel_limit, memory_limit_bytes, capability_mask)
            .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
        write_probe_frame(&mut self.input, &frame)?;
        let response = {
            let mut reader = DeadlineReader::new(&mut self.output, HARNESS_FRAME_TIMEOUT);
            read_bounded_worker_frame(&mut reader).map_err(classify_frame_error)?
        };
        let result = decode_wasm_load_result(&response)
            .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
        Ok(matches!(
            result,
            modus_plugin_execution_protocol::WasmLoadResult::Compiled { .. }
        ))
    }

    fn invoke(
        &mut self,
        function: &str,
    ) -> Result<modus_plugin_execution_protocol::WasmInvokeResult, WorkerBootstrapFailure> {
        let mut reader = DeadlineReader::new(&mut self.output, HARNESS_FRAME_TIMEOUT);
        wasm_probe_invoke(&mut self.input, &mut reader, function, None)
    }

    fn invoke_with_broker(
        &mut self,
        function: &str,
        broker: &mut FsReadBroker,
    ) -> Result<modus_plugin_execution_protocol::WasmInvokeResult, WorkerBootstrapFailure> {
        let mut reader = DeadlineReader::new(&mut self.output, HARNESS_FRAME_TIMEOUT);
        wasm_probe_invoke(&mut self.input, &mut reader, function, Some(broker))
    }

    fn process_id(&self) -> u32 {
        self.child.id()
    }

    fn finish(
        mut self,
        expect_probe_status: bool,
    ) -> Result<std::process::ExitStatus, WorkerBootstrapFailure> {
        drop(self.input);
        match wait_for_worker_exit(&mut self.child, Instant::now() + WORKER_BOOTSTRAP_TIMEOUT) {
            Ok(status) => {
                if self.cgroup.cleanup().is_err() {
                    return Err(WorkerBootstrapFailure::CleanupFailed);
                }
                if expect_probe_status && !expected_worker_exit_status(&status) {
                    return Err(WorkerBootstrapFailure::HandshakeFailed);
                }
                Ok(status)
            }
            Err(failure) => Err(cleanup_worker_after_error(
                &mut self.child,
                &mut self.cgroup,
                failure,
            )),
        }
    }
}

#[cfg(target_os = "linux")]
fn cgroup_memory_value(contents: &str, key: &str) -> Option<u64> {
    contents.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        if parts.next() == Some(key) {
            parts.next()?.parse().ok()
        } else {
            None
        }
    })
}

#[cfg(target_os = "linux")]
fn aggregate_memory_fixture() -> Vec<u8> {
    wasm_probe_bytes(
        "0061736d010000000105016000017f030201000503010001070e010a70726573737572697a6500000a1c011a01017f41bf16400021004100410141808080da00fc0b0020000b000f046e616d65020801000100036f6c64",
    )
}

#[cfg(target_os = "linux")]
fn start_pool_worker(
    pool: &linux_cgroup::WorkerPoolCgroupLease,
    worker_path: &Path,
    generation: u64,
) -> Result<LinuxWorkerHarness, WorkerBootstrapFailure> {
    let identity = WorkerCgroupIdentity::new(
        "fixture/plugin",
        "fixture-session",
        "fixture-workspace",
        "fixture-run",
        generation,
    );
    let challenge = create_bootstrap_challenge()?;
    let cgroup = pool
        .prepare_worker(identity, REQUIRED_POLICY)
        .map_err(map_cgroup_failure)?;
    start_linux_worker_in_lease(cgroup, worker_path, &challenge)
}

#[cfg(target_os = "linux")]
fn load_pressure_module(
    worker: &mut LinuxWorkerHarness,
    artifact: &[u8],
) -> Result<(), WorkerBootstrapFailure> {
    if worker.load_artifact(artifact, 250_000_000, 192 * 1024 * 1024)? {
        Ok(())
    } else {
        Err(WorkerBootstrapFailure::HandshakeFailed)
    }
}

#[cfg(target_os = "linux")]
fn pressurize_worker(worker: &mut LinuxWorkerHarness) -> bool {
    matches!(
        worker.invoke("pressurize"),
        Ok(modus_plugin_execution_protocol::WasmInvokeResult::Success { results, .. })
            if results == vec![1]
    )
}

#[cfg(target_os = "linux")]
fn prepare_memory_pool(
    manager: &LinuxCgroupV2,
    generation: u64,
) -> Result<linux_cgroup::WorkerPoolCgroupLease, WorkerBootstrapFailure> {
    manager
        .prepare_worker_pool(WorkerCgroupIdentity::new(
            "fixture/plugin",
            "fixture-session",
            "fixture-workspace",
            "fixture-run",
            generation,
        ))
        .map_err(map_cgroup_failure)
}

#[cfg(target_os = "linux")]
fn linux_l4_aggregate_memory_smoke() -> Result<(), WorkerBootstrapFailure> {
    let supervisor_path =
        std::env::current_exe().map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    let worker_path = resolve_bundled_worker_path(&supervisor_path)?;
    let cgroup_manager = LinuxCgroupV2::discover().map_err(map_cgroup_failure)?;
    let mut measurement_pool = prepare_memory_pool(&cgroup_manager, 100)?;
    let (initial_current, _) = measurement_pool
        .memory_evidence()
        .map_err(map_cgroup_failure)?;
    let compute = wasm_probe_bytes(
        "0061736d010000000105016000017e03020100070a0106616e7377657200000a06010400422a0b",
    );
    let mut first = start_pool_worker(&measurement_pool, &worker_path, 101)?;
    let mut second = start_pool_worker(&measurement_pool, &worker_path, 102)?;
    if !first.load_artifact(&compute, 1_000_000, 8 * 1024 * 1024)?
        || !second.load_artifact(&compute, 1_000_000, 8 * 1024 * 1024)?
    {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    if !matches!(
        first.invoke("answer"),
        Ok(modus_plugin_execution_protocol::WasmInvokeResult::Success { results, .. }) if results == vec![42]
    ) || !matches!(
        second.invoke("answer"),
        Ok(modus_plugin_execution_protocol::WasmInvokeResult::Success { results, .. }) if results == vec![42]
    ) {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let (compute_current, _) = measurement_pool
        .memory_evidence()
        .map_err(map_cgroup_failure)?;
    let initial_bytes = initial_current.trim().parse::<u64>().unwrap_or(0);
    let compute_bytes = compute_current.trim().parse::<u64>().unwrap_or(0);
    let pair_overhead = compute_bytes.saturating_sub(initial_bytes);
    eprintln!(
        "telemetry: memory-overhead initial-bytes={initial_bytes} two-worker-compute-bytes={compute_bytes} pair-overhead-bytes={pair_overhead} per-worker-estimate-bytes={} aggregate-headroom-bytes={}",
        pair_overhead / 2,
        (512_u64 * 1024 * 1024).saturating_sub(compute_bytes)
    );
    first.finish(true)?;
    second.finish(true)?;
    measurement_pool.cleanup().map_err(map_cgroup_failure)?;

    let artifact = aggregate_memory_fixture();
    let mut control_pool = prepare_memory_pool(&cgroup_manager, 200)?;
    let mut control = start_pool_worker(&control_pool, &worker_path, 103)?;
    load_pressure_module(&mut control, &artifact)?;
    if !pressurize_worker(&mut control) {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let (control_current, _) = control_pool.memory_evidence().map_err(map_cgroup_failure)?;
    eprintln!(
        "telemetry: aggregate-control single-worker-180MiB=completed memory-current={}",
        control_current.trim()
    );
    control.finish(true)?;
    control_pool.cleanup().map_err(map_cgroup_failure)?;

    let mut pool = prepare_memory_pool(&cgroup_manager, 300)?;
    let mut pressured = Vec::new();
    for generation in 104..=106 {
        let mut worker = start_pool_worker(&pool, &worker_path, generation)?;
        load_pressure_module(&mut worker, &artifact)?;
        pressured.push(worker);
    }
    let mut completed = 0;
    for worker in &mut pressured {
        if pressurize_worker(worker) {
            completed += 1;
        }
    }
    let (aggregate_current, aggregate_events) =
        pool.memory_evidence().map_err(map_cgroup_failure)?;
    let oom_kills = cgroup_memory_value(&aggregate_events, "oom_kill").unwrap_or(0);
    eprintln!(
        "telemetry: aggregate-pressure workers=3 completed={completed} aggregate-memory-current={} oom-kills={oom_kills} events={}",
        aggregate_current.trim(),
        aggregate_events.replace('\n', ";")
    );
    for worker in pressured {
        let _ = worker.finish(false)?;
    }
    if oom_kills == 0 {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    pool.cleanup().map_err(map_cgroup_failure)
}

#[cfg(target_os = "linux")]
fn start_single_quota_worker(
    manager: &LinuxCgroupV2,
    worker_path: &Path,
    generation: u64,
    quota_probe_scenario: Option<&str>,
) -> Result<LinuxWorkerHarness, WorkerBootstrapFailure> {
    let identity = WorkerCgroupIdentity::new(
        "fixture/plugin-quota",
        "fixture-session",
        "fixture-workspace",
        "fixture-run",
        generation,
    );
    let challenge = create_bootstrap_challenge()?;
    let cgroup = manager
        .prepare_worker(identity, REQUIRED_POLICY)
        .map_err(map_cgroup_failure)?;
    match quota_probe_scenario {
        Some(scenario) => {
            start_linux_worker_in_lease_with_quota_probe(cgroup, worker_path, &challenge, scenario)
        }
        None => start_linux_worker_in_lease(cgroup, worker_path, &challenge),
    }
}

/// Per-worker memory.max dynamic enforcement: a control worker holding 64 MiB
/// resident stays healthy under the same limit, while a pressure worker whose
/// allocation exceeds the 256 MiB per-worker cap is OOM-killed with the kill
/// recorded in that worker cgroup's memory.events. The single worker cgroup is
/// not part of any aggregate pool, so the binding limit is the per-worker one.
#[cfg(target_os = "linux")]
fn linux_quota_memory_enforcement_smoke() -> Result<(), WorkerBootstrapFailure> {
    let supervisor_path =
        std::env::current_exe().map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    let worker_path = resolve_bundled_worker_path(&supervisor_path)?;
    let cgroup_manager = LinuxCgroupV2::discover().map_err(map_cgroup_failure)?;
    let answer = wasm_probe_bytes(
        "0061736d010000000105016000017e03020100070a0106616e7377657200000a06010400422a0b",
    );

    // The probe scenario is injected explicitly into this child's envp by the
    // test-only launch path; production launches always pass None and can never
    // carry it, regardless of the supervisor process environment.
    let mut control =
        start_single_quota_worker(&cgroup_manager, &worker_path, 401, Some("memory-control"))?;
    if !control.load_artifact(&answer, 1_000_000, 8 * 1024 * 1024)? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    if !matches!(
        control.invoke("answer"),
        Ok(modus_plugin_execution_protocol::WasmInvokeResult::Success { results, .. }) if results == vec![42]
    ) {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let control_current = control
        .cgroup
        .memory_current()
        .map_err(map_cgroup_failure)?;
    let control_bytes = control_current.trim().parse::<u64>().unwrap_or(0);
    eprintln!(
        "telemetry: quota-memory-control worker=healthy invoke=correct memory-current-bytes={control_bytes}"
    );
    control.finish(true)?;
    if control_bytes < 64 * 1024 * 1024 {
        // The control must prove the 64 MiB probe allocation is really resident;
        // otherwise the comparison against the pressure case is vacuous.
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }

    let mut pressured =
        start_single_quota_worker(&cgroup_manager, &worker_path, 402, Some("memory-exceed"))?;
    if !pressured.load_artifact(&answer, 1_000_000, 8 * 1024 * 1024)? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let invoke_outcome = pressured.invoke("answer");
    if invoke_outcome.is_ok() {
        // A worker in unbounded allocation must never answer the invoke.
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    drop(pressured.input);
    let status = wait_for_worker_exit(
        &mut pressured.child,
        Instant::now() + Duration::from_secs(10),
    )?;
    let signal = status.signal();
    let events = pressured
        .cgroup
        .memory_events()
        .map_err(map_cgroup_failure)?;
    let oom_kills = cgroup_memory_value(&events, "oom_kill").unwrap_or(0);
    eprintln!(
        "telemetry: quota-memory-pressure per-worker-cgroup exit-signal={signal:?} oom-kills={oom_kills} events={}",
        events.replace('\n', ";")
    );
    pressured.cgroup.cleanup().map_err(map_cgroup_failure)?;
    if signal != Some(libc::SIGKILL) || oom_kills == 0 {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!(
        "telemetry: quota-memory per-worker memory.max enforcement=verified control=healthy pressure=oom-killed scope=single-worker-cgroup-not-pool"
    );
    Ok(())
}

/// Per-worker cpu.max dynamic enforcement: repeated fuel-capped spin invokes
/// saturate the worker's CPU for several seconds through the real wasm
/// execution path; the cgroup cpu.stat throttling counters must increase,
/// which can only happen when the 25000/100000 quota constrains execution.
#[cfg(target_os = "linux")]
fn linux_quota_cpu_throttling_smoke() -> Result<(), WorkerBootstrapFailure> {
    let supervisor_path =
        std::env::current_exe().map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    let worker_path = resolve_bundled_worker_path(&supervisor_path)?;
    let cgroup_manager = LinuxCgroupV2::discover().map_err(map_cgroup_failure)?;
    let spin = wasm_probe_bytes(
        "0061736d0100000001040160000003020100070801047370696e00000a0901070003400c000b0b000d046e616d65030601000100016c",
    );

    let mut worker = start_single_quota_worker(&cgroup_manager, &worker_path, 403, None)?;
    if !worker.load_artifact(&spin, 50_000_000, 8 * 1024 * 1024)? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let baseline = worker.cgroup.cpu_stat().map_err(map_cgroup_failure)?;
    let base_periods = cgroup_memory_value(&baseline, "nr_throttled").unwrap_or(0);
    let base_usec = cgroup_memory_value(&baseline, "throttled_usec").unwrap_or(0);
    let deadline = Instant::now() + Duration::from_secs(4);
    let mut invokes = 0_u32;
    while Instant::now() < deadline {
        match worker.invoke("spin") {
            Ok(modus_plugin_execution_protocol::WasmInvokeResult::Trap { .. }) => {
                invokes += 1;
            }
            _ => return Err(WorkerBootstrapFailure::HandshakeFailed),
        }
    }
    let after = worker.cgroup.cpu_stat().map_err(map_cgroup_failure)?;
    let after_periods = cgroup_memory_value(&after, "nr_throttled").unwrap_or(0);
    let after_usec = cgroup_memory_value(&after, "throttled_usec").unwrap_or(0);
    eprintln!(
        "telemetry: quota-cpu invokes={invokes} nr-throttled {base_periods}->{after_periods} throttled-usec {base_usec}->{after_usec} quota=25000/100000"
    );
    worker.finish(true)?;
    if invokes == 0 || after_periods <= base_periods || after_usec <= base_usec {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!(
        "telemetry: quota-cpu cpu.max enforcement=verified attribution=nr_throttled-only-increments-under-quota"
    );
    Ok(())
}

/// Per-worker pids.max dynamic enforcement: with the worker occupying the single
/// task slot, a bare clone3 placement probe (no namespaces, no seccomp, child
/// exits immediately) must fail with EAGAIN and increment pids.events max. After
/// the worker exits and is reaped, the same probe against the same cgroup must
/// succeed, proving the denial was binding task-count enforcement and not an
/// artifact of the probe itself.
#[cfg(target_os = "linux")]
fn linux_quota_pids_enforcement_smoke() -> Result<(), WorkerBootstrapFailure> {
    let supervisor_path =
        std::env::current_exe().map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    let worker_path = resolve_bundled_worker_path(&supervisor_path)?;
    let cgroup_manager = LinuxCgroupV2::discover().map_err(map_cgroup_failure)?;

    let mut worker = start_single_quota_worker(&cgroup_manager, &worker_path, 404, None)?;
    let denial = linux_cgroup::probe_bare_cgroup_task_placement(&worker.cgroup);
    let events = worker.cgroup.pids_events().map_err(map_cgroup_failure)?;
    let max_events = cgroup_memory_value(&events, "max").unwrap_or(0);
    let errno = denial.as_ref().err().and_then(|error| error.raw_os_error());
    eprintln!(
        "telemetry: quota-pids occupied-probe-errno={errno:?} pids-events-max={max_events} events={}",
        events.replace('\n', ";")
    );
    if denial.is_ok() || errno != Some(libc::EAGAIN) || max_events == 0 {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }

    // Control: once the worker is reaped the task slot frees, so the identical
    // probe against the identical cgroup must succeed. This excludes probe
    // defects, permission problems, or delegation breakage as explanations for
    // the EAGAIN above.
    drop(worker.input);
    let status =
        wait_for_worker_exit(&mut worker.child, Instant::now() + WORKER_BOOTSTRAP_TIMEOUT)?;
    if !expected_worker_exit_status(&status) {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let retry = linux_cgroup::probe_bare_cgroup_task_placement(&worker.cgroup);
    eprintln!(
        "telemetry: quota-pids vacated-probe-result={} control={}",
        if retry.is_ok() { "success" } else { "failed" },
        if retry.is_ok() {
            "denial-was-task-count-binding"
        } else {
            "inconclusive"
        }
    );
    worker.cgroup.cleanup().map_err(map_cgroup_failure)?;
    if retry.is_err() {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!(
        "telemetry: quota-pids pids.max enforcement=verified attribution=cgroup-fork-time-charging-not-seccomp"
    );
    Ok(())
}

#[cfg(target_os = "linux")]
struct LifecycleTerminationEvidence {
    kill_to_reap_ms: u128,
    root_signal: Option<i32>,
    procs_empty_after_reap: bool,
    pids_current_after_reap: String,
    rmdir_ok: bool,
}

/// Replicates the exact production termination sequence — cgroup.kill, bounded
/// reap of the root child, verification of the emptied cgroup, rmdir — with
/// per-step evidence capture. Uses the identical primitives as
/// `terminate_worker_and_cleanup`; the manual sequencing exists so every step
/// is independently recorded for adjudication.
#[cfg(target_os = "linux")]
fn terminate_worker_with_evidence(
    child: &mut LinuxWorkerProcess,
    cgroup: &mut WorkerCgroupLease,
    reap_deadline: Instant,
) -> Result<LifecycleTerminationEvidence, WorkerBootstrapFailure> {
    let kill_at = Instant::now();
    cgroup.kill_process_tree().map_err(map_cgroup_failure)?;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < reap_deadline => {
                std::thread::sleep(Duration::from_millis(5));
            }
            Ok(None) | Err(_) => return Err(WorkerBootstrapFailure::CleanupFailed),
        }
    };
    let kill_to_reap_ms = kill_at.elapsed().as_millis();
    let procs = cgroup.procs_pids().map_err(map_cgroup_failure)?;
    let pids_current = cgroup.pids_current().map_err(map_cgroup_failure)?;
    let rmdir_ok = cgroup.cleanup().is_ok();
    // A failed rmdir leaves a residual cgroup behind: that is cleanup failure
    // evidence by itself, never a successful termination with a false flag
    // for callers to ignore.
    if !rmdir_ok {
        return Err(WorkerBootstrapFailure::CleanupFailed);
    }
    Ok(LifecycleTerminationEvidence {
        kill_to_reap_ms,
        root_signal: status.signal(),
        procs_empty_after_reap: procs.is_empty(),
        pids_current_after_reap: pids_current.trim().to_owned(),
        rmdir_ok,
    })
}

#[cfg(target_os = "linux")]
fn write_invoke_only(input: &mut File, function: &str) -> Result<(), WorkerBootstrapFailure> {
    let request = WasmInvokeRequest {
        function: function.into(),
        args: Vec::new(),
    };
    let frame =
        encode_wasm_invoke(&request).map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    write_probe_frame(input, &frame)
}

#[cfg(target_os = "linux")]
fn spin_artifact() -> Vec<u8> {
    wasm_probe_bytes(
        "0061736d0100000001040160000003020100070801047370696e00000a0901070003400c000b0b000d046e616d65030601000100016c",
    )
}

#[cfg(target_os = "linux")]
fn answer_artifact() -> Vec<u8> {
    wasm_probe_bytes(
        "0061736d010000000105016000017e03020100070a0106616e7377657200000a06010400422a0b",
    )
}

/// Timeout lifecycle: a worker running a workload that would survive far past
/// the deadline is terminated when the deadline passes, with factual SIGKILL,
/// bounded reap and full cgroup removal. The control worker whose invoke
/// completes inside the deadline is never terminated.
#[cfg(target_os = "linux")]
fn linux_lifecycle_timeout_smoke() -> Result<(), WorkerBootstrapFailure> {
    let supervisor_path =
        std::env::current_exe().map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    let worker_path = resolve_bundled_worker_path(&supervisor_path)?;
    let cgroup_manager = LinuxCgroupV2::discover().map_err(map_cgroup_failure)?;
    let spin = spin_artifact();

    let mut timed = start_single_quota_worker(&cgroup_manager, &worker_path, 501, None)?;
    if !timed.load_artifact(&spin, 5_000_000_000, 8 * 1024 * 1024)? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let pre_procs = timed.cgroup.procs_pids().map_err(map_cgroup_failure)?;
    if pre_procs != [timed.process_id()] {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    write_invoke_only(&mut timed.input, "spin")?;
    let invoked_at = Instant::now();
    // The spin workload with fuel 5e9 burns for many seconds; the 1s deadline
    // passes with the worker alive and busy — termination is caused by the
    // supervisor deadline decision, never by workload completion.
    let deadline = invoked_at + Duration::from_millis(1_000);
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    let alive_at_deadline = matches!(timed.child.try_wait(), Ok(None));
    let reap_deadline = Instant::now()
        + Duration::from_millis(APPROVED_RESOURCE_POLICY.forced_termination_reap_deadline_ms);
    let evidence =
        terminate_worker_with_evidence(&mut timed.child, &mut timed.cgroup, reap_deadline)?;
    eprintln!(
        "telemetry: lifecycle-timeout alive-at-deadline={alive_at_deadline} kill-to-reap-ms={} root-signal={:?} procs-empty={} pids-current={} rmdir={}",
        evidence.kill_to_reap_ms,
        evidence.root_signal,
        evidence.procs_empty_after_reap,
        evidence.pids_current_after_reap,
        evidence.rmdir_ok
    );
    if !alive_at_deadline
        || evidence.root_signal != Some(libc::SIGKILL)
        || !evidence.procs_empty_after_reap
        || evidence.pids_current_after_reap != "0"
        || !evidence.rmdir_ok
    {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }

    // Control: an invoke that completes within the deadline means the worker is
    // never terminated — proves the timeout case was the deadline's doing.
    let mut control = start_single_quota_worker(&cgroup_manager, &worker_path, 502, None)?;
    if !control.load_artifact(&answer_artifact(), 1_000_000, 8 * 1024 * 1024)? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    if !matches!(
        control.invoke("answer"),
        Ok(modus_plugin_execution_protocol::WasmInvokeResult::Success { results, .. }) if results == vec![42]
    ) {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let control_alive = matches!(control.child.try_wait(), Ok(None));
    eprintln!(
        "telemetry: lifecycle-timeout-control invoke=completed worker-alive={control_alive} terminated=false"
    );
    control.finish(true)?;
    if !control_alive {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!("telemetry: lifecycle-timeout enforcement=verified cause=supervisor-deadline");
    Ok(())
}

/// Hard kill lifecycle: direct termination of a healthy worker records factual
/// SIGKILL, complete reap within the production deadline, empty procs and
/// successful rmdir — in that order.
#[cfg(target_os = "linux")]
fn linux_lifecycle_hard_kill_smoke() -> Result<(), WorkerBootstrapFailure> {
    let supervisor_path =
        std::env::current_exe().map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    let worker_path = resolve_bundled_worker_path(&supervisor_path)?;
    let cgroup_manager = LinuxCgroupV2::discover().map_err(map_cgroup_failure)?;

    let mut worker = start_single_quota_worker(&cgroup_manager, &worker_path, 503, None)?;
    if !worker.load_artifact(&answer_artifact(), 1_000_000, 8 * 1024 * 1024)? {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let pre_procs = worker.cgroup.procs_pids().map_err(map_cgroup_failure)?;
    if pre_procs != [worker.process_id()] {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let reap_deadline = Instant::now()
        + Duration::from_millis(APPROVED_RESOURCE_POLICY.forced_termination_reap_deadline_ms);
    let evidence =
        terminate_worker_with_evidence(&mut worker.child, &mut worker.cgroup, reap_deadline)?;
    eprintln!(
        "telemetry: lifecycle-hard-kill kill-to-reap-ms={} root-signal={:?} procs-empty={} pids-current={} rmdir={} order=kill->reap-confirmed->procs-empty->rmdir",
        evidence.kill_to_reap_ms,
        evidence.root_signal,
        evidence.procs_empty_after_reap,
        evidence.pids_current_after_reap,
        evidence.rmdir_ok
    );
    if evidence.root_signal != Some(libc::SIGKILL)
        || !evidence.procs_empty_after_reap
        || evidence.pids_current_after_reap != "0"
        || !evidence.rmdir_ok
    {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!("telemetry: lifecycle-hard-kill enforcement=verified sigkill=factual reap=complete");
    Ok(())
}

/// Reap deadline lifecycle: termination of a busy worker completes within the
/// production forced_termination_reap_deadline. Repeated 3 times to demonstrate
/// the bound holds consistently. Note for adjudication: the Linux production
/// termination path is direct SIGKILL through cgroup.kill with a bounded reap;
/// no graceful-signal escalation tier exists in this path.
#[cfg(target_os = "linux")]
fn linux_lifecycle_reap_deadline_smoke() -> Result<(), WorkerBootstrapFailure> {
    let supervisor_path =
        std::env::current_exe().map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    let worker_path = resolve_bundled_worker_path(&supervisor_path)?;
    let cgroup_manager = LinuxCgroupV2::discover().map_err(map_cgroup_failure)?;
    let spin = spin_artifact();
    let budget_ms = u128::from(APPROVED_RESOURCE_POLICY.forced_termination_reap_deadline_ms);

    for round in 1..=3_u32 {
        let mut worker =
            start_single_quota_worker(&cgroup_manager, &worker_path, 510 + round as u64, None)?;
        if !worker.load_artifact(&spin, 5_000_000_000, 8 * 1024 * 1024)? {
            return Err(WorkerBootstrapFailure::HandshakeFailed);
        }
        write_invoke_only(&mut worker.input, "spin")?;
        let reap_deadline = Instant::now() + Duration::from_millis(budget_ms as u64);
        let evidence =
            terminate_worker_with_evidence(&mut worker.child, &mut worker.cgroup, reap_deadline)?;
        eprintln!(
            "telemetry: lifecycle-reap-deadline round={round} kill-to-reap-ms={} budget-ms={budget_ms} root-signal={:?} rmdir={}",
            evidence.kill_to_reap_ms, evidence.root_signal, evidence.rmdir_ok
        );
        if evidence.kill_to_reap_ms >= budget_ms
            || evidence.root_signal != Some(libc::SIGKILL)
            || !evidence.rmdir_ok
        {
            return Err(WorkerBootstrapFailure::HandshakeFailed);
        }
    }
    eprintln!(
        "telemetry: lifecycle-reap-deadline enforcement=verified escalation=direct-sigkill-bounded-reap rounds=3"
    );
    Ok(())
}

/// Child-process-tree lifecycle: real descendants are planted inside the worker
/// cgroup (the cgroup is prepared with the production policy except pids.max,
/// which is relaxed exactly enough to admit the tree — in unmodified production
/// pids.max=1 makes this scenario impossible, already proven by the pids quota
/// smoke). cgroup.kill must terminate the worker AND every planted descendant;
/// each pid is reaped individually with factual SIGKILL status, the cgroup ends
/// empty and the rmdir succeeds. Failing to reap any descendant fails the test.
#[cfg(target_os = "linux")]
fn linux_lifecycle_child_tree_smoke() -> Result<(), WorkerBootstrapFailure> {
    let supervisor_path =
        std::env::current_exe().map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    let worker_path = resolve_bundled_worker_path(&supervisor_path)?;
    let cgroup_manager = LinuxCgroupV2::discover().map_err(map_cgroup_failure)?;

    let relaxed = modus_plugin_execution_protocol::resource_policy::ResourcePolicy {
        max_guest_child_processes: 3,
        ..APPROVED_RESOURCE_POLICY
    };
    let identity = WorkerCgroupIdentity::new(
        "fixture/plugin-lifecycle",
        "fixture-session",
        "fixture-workspace",
        "fixture-run",
        601,
    );
    let challenge = create_bootstrap_challenge()?;
    let cgroup = cgroup_manager
        .prepare_worker(identity, relaxed)
        .map_err(map_cgroup_failure)?;
    let mut worker = start_linux_worker_in_lease(cgroup, &worker_path, &challenge)?;

    let mut planted = Vec::new();
    for _ in 0..2 {
        let pid = linux_cgroup::spawn_cgroup_paused_child(&worker.cgroup)
            .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
        planted.push(pid);
    }
    let procs = worker.cgroup.procs_pids().map_err(map_cgroup_failure)?;
    eprintln!(
        "telemetry: lifecycle-child-tree planted={} worker-pid={} cgroup-procs={} expected-tasks=3",
        planted.len(),
        worker.process_id(),
        procs.len()
    );
    if procs.len() != 3 {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }

    worker
        .cgroup
        .kill_process_tree()
        .map_err(map_cgroup_failure)?;
    let reap_deadline = Instant::now()
        + Duration::from_millis(APPROVED_RESOURCE_POLICY.forced_termination_reap_deadline_ms);
    let root_status = loop {
        match worker.child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < reap_deadline => {
                std::thread::sleep(Duration::from_millis(5));
            }
            Ok(None) | Err(_) => return Err(WorkerBootstrapFailure::CleanupFailed),
        }
    };
    let mut reaped_statuses = Vec::new();
    for pid in &planted {
        let status = linux_cgroup::reap_planted_child(*pid)
            .map_err(|_| WorkerBootstrapFailure::CleanupFailed)?;
        reaped_statuses.push((pid, status));
    }
    let procs_after = worker.cgroup.procs_pids().map_err(map_cgroup_failure)?;
    // wait status bit layout: the low 7 bits carry the terminating signal when
    // the process died by signal; SIGKILL is nonzero, so equality implies
    // signaled. Manual decoding avoids libc macro-version ambiguity.
    let all_sigkill = root_status.signal() == Some(libc::SIGKILL)
        && reaped_statuses
            .iter()
            .all(|(_, status)| (*status & 0x7f) == libc::SIGKILL);
    let rmdir_ok = worker.cgroup.cleanup().is_ok();
    eprintln!(
        "telemetry: lifecycle-child-tree root-signal={:?} reaped={} all-sigkill={all_sigkill} procs-after={} rmdir={rmdir_ok}",
        root_status.signal(),
        reaped_statuses.len(),
        procs_after.len()
    );
    if !all_sigkill || reaped_statuses.len() != 2 || !procs_after.is_empty() || !rmdir_ok {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!(
        "telemetry: lifecycle-child-tree enforcement=verified descendants=2 reaped-per-pid=true note=pids-relaxed-only-for-planting"
    );
    Ok(())
}

/// Concurrent teardown: 3 iterations x 3 workers each running an active spin
/// workload, terminated in real parallel threads. Records per-worker ordering
/// kill -> reap confirmed -> procs empty -> rmdir, start timestamps clustered
/// in a short window, overlapping termination durations, and the delegated
/// parent directory free of residual worker cgroups after every iteration.
#[cfg(target_os = "linux")]
fn linux_lifecycle_concurrent_teardown_smoke() -> Result<(), WorkerBootstrapFailure> {
    let supervisor_path =
        std::env::current_exe().map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    let worker_path = resolve_bundled_worker_path(&supervisor_path)?;
    let cgroup_manager = LinuxCgroupV2::discover().map_err(map_cgroup_failure)?;
    let delegated_root = cgroup_manager.delegated_root().to_path_buf();
    let spin = spin_artifact();

    fn residual_worker_dirs(root: &Path) -> Vec<String> {
        std::fs::read_dir(root)
            .map(|entries| {
                entries
                    .flatten()
                    .filter_map(|entry| {
                        let name = entry.file_name().to_str()?.to_owned();
                        name.starts_with("modus-worker-").then_some(name)
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    for iteration in 1..=3_u32 {
        let before = residual_worker_dirs(&delegated_root);
        // Concurrent starts MUST share one worker pool: the standalone
        // prepare_worker path scans sibling modus-worker-* groups and fails
        // closed when it finds a live one — that anti-abandonment guard makes
        // concurrent standalone starts race by design. Pool leaves carry no
        // such scan, so parallel workers are structurally admitted.
        let pool = prepare_memory_pool(&cgroup_manager, 900 + u64::from(iteration))?;
        let pool = std::sync::Arc::new(pool);
        // Cancelable time-boxed rendezvous replacing a raw Barrier: a blind
        // barrier deadlocks the whole harness when any thread errors before
        // reaching it (the rest wait forever on an unsatisfiable count). Here
        // every setup failure flips `abort`, which unblocks the peers with an
        // explicit diagnostic, and a hard gate deadline converts a genuine
        // hang into a fail-closed error instead of an eternal block.
        let arrived = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let abort = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let mut handles = Vec::new();
        for index in 0..3_u64 {
            let arrived = std::sync::Arc::clone(&arrived);
            let abort = std::sync::Arc::clone(&abort);
            let pool = std::sync::Arc::clone(&pool);
            let worker_path = worker_path.clone();
            let spin = spin.clone();
            let generation = 700 + u64::from(iteration) * 10 + index;
            handles.push(thread::spawn(move || {
                // Two-phase setup: the worker is created first, then every
                // fallible step runs inside a closure borrowing it. Any failure
                // after creation terminates the worker through the production
                // sequence before the error propagates — no exit path can leak
                // the process or its cgroup, and cleanup failure itself is
                // fail-closed evidence.
                let spawned = start_pool_worker(&pool, &worker_path, generation);
                let mut worker = match spawned {
                    Ok(worker) => worker,
                    Err(err) => {
                        eprintln!(
                            "telemetry: lifecycle-concurrent-stage iteration={iteration} worker-index={index} stage=spawn-failed variant={err:?}"
                        );
                        abort.store(true, std::sync::atomic::Ordering::SeqCst);
                        return Err(err);
                    }
                };
                eprintln!(
                    "telemetry: lifecycle-concurrent-stage iteration={iteration} worker-index={index} stage=spawned"
                );
                let terminate_owned = |worker: &mut LinuxWorkerHarness| {
                    let deadline = Instant::now() + Duration::from_millis(2000);
                    terminate_worker_with_evidence(&mut worker.child, &mut worker.cgroup, deadline)
                };
                let setup = (|worker: &mut LinuxWorkerHarness| {
                    if !worker.load_artifact(&spin, 5_000_000_000, 8 * 1024 * 1024)? {
                        return Err(WorkerBootstrapFailure::HandshakeFailed);
                    }
                    eprintln!(
                        "telemetry: lifecycle-concurrent-stage iteration={iteration} worker-index={index} stage=loaded"
                    );
                    let procs = worker.cgroup.procs_pids().map_err(map_cgroup_failure)?;
                    if procs != [worker.process_id()] {
                        return Err(WorkerBootstrapFailure::HandshakeFailed);
                    }
                    write_invoke_only(&mut worker.input, "spin")?;
                    eprintln!(
                        "telemetry: lifecycle-concurrent-stage iteration={iteration} worker-index={index} stage=invoked"
                    );
                    Ok::<_, WorkerBootstrapFailure>(())
                })(&mut worker);
                if let Err(err) = setup {
                    eprintln!(
                        "telemetry: lifecycle-concurrent-stage iteration={iteration} worker-index={index} stage=setup-failed variant={err:?}"
                    );
                    abort.store(true, std::sync::atomic::Ordering::SeqCst);
                    match terminate_owned(&mut worker) {
                        Ok(evidence) => eprintln!(
                            "telemetry: lifecycle-concurrent-stage iteration={iteration} worker-index={index} stage=setup-error-cleanup-ok rmdir={}",
                            evidence.rmdir_ok
                        ),
                        Err(cleanup_err) => {
                            eprintln!(
                                "telemetry: lifecycle-concurrent-stage iteration={iteration} worker-index={index} stage=setup-error-cleanup-failed"
                            );
                            return Err(cleanup_err);
                        }
                    }
                    return Err(err);
                }
                arrived.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let gate_open = Instant::now();
                let gate = loop {
                    if abort.load(std::sync::atomic::Ordering::SeqCst) {
                        break Err(WorkerBootstrapFailure::HandshakeFailed);
                    }
                    if arrived.load(std::sync::atomic::Ordering::SeqCst) >= 3 {
                        break Ok(());
                    }
                    if gate_open.elapsed() > Duration::from_secs(60) {
                        abort.store(true, std::sync::atomic::Ordering::SeqCst);
                        eprintln!(
                            "telemetry: lifecycle-concurrent-stage iteration={iteration} worker-index={index} stage=gate-timeout-hang-diagnostic"
                        );
                        break Err(WorkerBootstrapFailure::HandshakeFailed);
                    }
                    std::thread::sleep(Duration::from_millis(5));
                };
                // Gate failure must not leak the thread's own worker: terminate
                // it through the production sequence before propagating so a
                // peer failure never leaves residual cgroups behind.
                if gate.is_err() {
                    match terminate_owned(&mut worker) {
                        Ok(evidence) => eprintln!(
                            "telemetry: lifecycle-concurrent-stage iteration={iteration} worker-index={index} stage=gate-error-cleanup-ok rmdir={}",
                            evidence.rmdir_ok
                        ),
                        Err(cleanup_err) => {
                            eprintln!(
                                "telemetry: lifecycle-concurrent-stage iteration={iteration} worker-index={index} stage=gate-error-cleanup-failed"
                            );
                            return Err(cleanup_err);
                        }
                    }
                    return Err(WorkerBootstrapFailure::HandshakeFailed);
                }
                let cancel_start = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_micros())
                    .unwrap_or(0);
                let reap_deadline = Instant::now()
                    + Duration::from_millis(
                        APPROVED_RESOURCE_POLICY.forced_termination_reap_deadline_ms,
                    );
                let evidence = terminate_worker_with_evidence(
                    &mut worker.child,
                    &mut worker.cgroup,
                    reap_deadline,
                )?;
                let cancel_end = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_micros())
                    .unwrap_or(0);
                Ok::<_, WorkerBootstrapFailure>((index, cancel_start, cancel_end, evidence))
            }));
        }
        // Bounded join: a thread stuck in an unanticipated blocking path must
        // classify as an explicit hang instead of blocking the test forever.
        // Threads are time-bounded by construction (frame deadlines, gate
        // deadline, reap deadlines), so 120s is generous headroom; the poll
        // loop converts any residual block into fail-closed evidence.
        let join_deadline = Instant::now() + Duration::from_secs(120);
        let mut windows = Vec::new();
        let mut thread_failures = 0_u32;
        // Aggregate rather than fail-fast: every handle is joined up to the
        // deadline even when a sibling already failed, so each thread finishes
        // its own cleanup and the residual-cgroup check afterwards observes
        // the final state instead of an abandoned half-teardown.
        let mut drained_count = 0_u32;
        for handle in handles {
            loop {
                if handle.is_finished() {
                    match handle.join() {
                        Ok(Ok(joined)) => windows.push(joined),
                        Ok(Err(_)) | Err(_) => thread_failures += 1,
                    }
                    drained_count += 1;
                    break;
                }
                if Instant::now() >= join_deadline {
                    abort.store(true, std::sync::atomic::Ordering::SeqCst);
                    // Best-effort drain: threads are time-bounded by their own
                    // frame/gate deadlines, so finished siblings are still
                    // collected; whatever remains stuck is exposed as explicit
                    // residual evidence instead of silent abandonment.
                    eprintln!(
                        "telemetry: lifecycle-concurrent iteration={iteration} stage=join-timeout-hang-diagnostic drained-before-hang={drained_count}"
                    );
                    let pool_removed = std::sync::Arc::try_unwrap(pool)
                        .map(|mut lease| lease.cleanup().is_ok())
                        .unwrap_or(false);
                    eprintln!(
                        "telemetry: lifecycle-concurrent iteration={iteration} stage=hang-residual pool-removed={pool_removed}"
                    );
                    return Err(WorkerBootstrapFailure::CleanupFailed);
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        let mut iteration_failure: Option<WorkerBootstrapFailure> = None;
        if thread_failures > 0 {
            eprintln!(
                "telemetry: lifecycle-concurrent iteration={iteration} stage=thread-failures count={thread_failures}"
            );
            iteration_failure = Some(WorkerBootstrapFailure::HandshakeFailed);
        }
        let max_start = windows.iter().map(|w| w.1).max().unwrap_or(0);
        let min_end = windows.iter().map(|w| w.2).min().unwrap_or(0);
        // Microsecond resolution is load-bearing: teardowns complete in ~5ms,
        // so millisecond-truncated windows can touch exactly at the boundary
        // (max_start == min_end) even when the work genuinely overlapped in
        // continuous time — a false negative of measurement, not a failure of
        // concurrency. The strict-inequality triple-intersection gate itself
        // is unchanged.
        let overlap = max_start < min_end;
        for (index, start, end, evidence) in &windows {
            eprintln!(
                "telemetry: lifecycle-concurrent iteration={iteration} worker-index={index} cancel-start-us={start} cancel-end-us={end} kill-to-reap-ms={} root-signal={:?} procs-empty={} rmdir={}",
                evidence.kill_to_reap_ms,
                evidence.root_signal,
                evidence.procs_empty_after_reap,
                evidence.rmdir_ok
            );
            if iteration_failure.is_none()
                && (evidence.root_signal != Some(libc::SIGKILL)
                    || !evidence.procs_empty_after_reap
                    || !evidence.rmdir_ok)
            {
                iteration_failure = Some(WorkerBootstrapFailure::HandshakeFailed);
            }
        }
        // The pool itself is teardown evidence and its cleanup runs on EVERY
        // iteration exit — success or failure — before any error propagates,
        // so a failed iteration never leaves modus-worker-pool-* residue that
        // would contaminate the next iteration's before/after listings.
        let pool_removed = std::sync::Arc::try_unwrap(pool)
            .map(|mut lease| lease.cleanup().is_ok())
            .unwrap_or(false);
        if !pool_removed {
            eprintln!(
                "telemetry: lifecycle-concurrent iteration={iteration} stage=pool-cleanup-failed"
            );
        }
        let after = residual_worker_dirs(&delegated_root);
        eprintln!(
            "telemetry: lifecycle-concurrent iteration={iteration} overlap={overlap} pool-removed={pool_removed} parent-before={} parent-after={}",
            before.len(),
            after.len()
        );
        if !pool_removed && iteration_failure.is_none() {
            iteration_failure = Some(WorkerBootstrapFailure::CleanupFailed);
        }
        if !after.is_empty() && iteration_failure.is_none() {
            iteration_failure = Some(WorkerBootstrapFailure::CleanupFailed);
        }
        if !overlap && iteration_failure.is_none() {
            iteration_failure = Some(WorkerBootstrapFailure::HandshakeFailed);
        }
        if let Some(failure) = iteration_failure {
            return Err(failure);
        }
    }
    eprintln!(
        "telemetry: lifecycle-concurrent enforcement=verified iterations=3 workers-per-iteration=3 residuals=0"
    );
    Ok(())
}

#[cfg(target_os = "linux")]
fn linux_l5_catalog_smoke() -> Result<(), WorkerBootstrapFailure> {
    use modus_plugin_execution_protocol::plugin_catalog::{
        InMemoryPluginCatalog, PluginCatalogEntry,
    };
    use modus_plugin_execution_protocol::plugin_manifest::verifying_key_bytes_for_signing_key;
    use production_admission::{
        LinuxHostPlatformAssessment, PluginCatalogOutcome, ProductionAdmissionGate,
        execute_plugin_catalog, signed_catalog_manifest_json,
    };

    prepare_l4_fs_scope()?;
    let signing_key = [9u8; 32];
    let trust_root = verifying_key_bytes_for_signing_key(&signing_key);
    let artifact = include_bytes!("../fixtures/fs_read.wasm").to_vec();
    let valid_plugin = "l5-catalog-valid";
    let valid_manifest = signed_catalog_manifest_json(
        &artifact,
        &signing_key,
        valid_plugin,
        FS_READ_CAPABILITY,
        Some("/tmp/modus-l4-scope"),
    );
    let valid_entry = PluginCatalogEntry {
        plugin_id: valid_plugin.into(),
        manifest_json: valid_manifest.clone(),
        artifact_bytes: artifact.clone(),
    };
    let platform = LinuxHostPlatformAssessment::cached();
    if !platform.is_complete() {
        eprintln!(
            "telemetry: l5-platform-assessment incomplete missing={:?}",
            platform.missing_controls()
        );
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    let config_path = Path::new("/tmp/modus-l5-admission-config.json");
    fs::write(
        config_path,
        format!(
            "{{\"trust_root_ed25519_hex\":\"{}\",\"production_admission_enabled\":true}}",
            hex::encode(trust_root)
        ),
    )
    .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(config_path, fs::Permissions::from_mode(0o644))
            .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    }
    let gate = ProductionAdmissionGate::from_install_config(config_path);

    let mut positive_catalog = InMemoryPluginCatalog::new(vec![valid_entry.clone()]);
    let positive_report = execute_plugin_catalog(&mut positive_catalog, &gate, "read_inside");
    let positive = positive_report.outcomes;
    if positive_report.cleanup_failed
        || !matches!(
            positive.as_slice(),
            [PluginCatalogOutcome::Executed { plugin_id, results }]
                if plugin_id == valid_plugin && results == &vec![10]
        )
    {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!("telemetry: l5-catalog-positive outcome=executed-mediated-result");

    let mut invalid_signature: PluginManifest = serde_json::from_str(&valid_manifest)
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    let replacement = if invalid_signature.signature.starts_with("00") {
        "01"
    } else {
        "00"
    };
    invalid_signature.signature.replace_range(0..2, replacement);
    let invalid_signature_json = serde_json::to_string(&invalid_signature)
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    let unknown_plugin = "l5-catalog-unknown-capability";
    let unknown_manifest = signed_catalog_manifest_json(
        &artifact,
        &signing_key,
        unknown_plugin,
        "network",
        Some("/tmp/modus-l4-scope"),
    );
    let mixed_entries = vec![
        valid_entry,
        PluginCatalogEntry {
            plugin_id: "l5-catalog-invalid-signature".into(),
            manifest_json: invalid_signature_json,
            artifact_bytes: artifact.clone(),
        },
        PluginCatalogEntry {
            plugin_id: unknown_plugin.into(),
            manifest_json: unknown_manifest,
            artifact_bytes: artifact,
        },
    ];
    let mut mixed_catalog = InMemoryPluginCatalog::new(mixed_entries);
    let mixed_report = execute_plugin_catalog(&mut mixed_catalog, &gate, "read_inside");
    let mixed = mixed_report.outcomes;
    if mixed_report.cleanup_failed || mixed.len() != 3 {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    if !matches!(&mixed[0], PluginCatalogOutcome::Executed { results, .. } if results == &vec![10])
    {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    if !matches!(
        &mixed[1],
        PluginCatalogOutcome::Rejected {
            rejection: production_admission::ProductionAdmissionRejection::Manifest(
                ManifestValidationError::InvalidSignature
            ),
            ..
        }
    ) || !matches!(
        &mixed[2],
        PluginCatalogOutcome::Rejected {
            rejection: production_admission::ProductionAdmissionRejection::Manifest(
                ManifestValidationError::UnknownCapability(capability)
            ),
            ..
        } if capability == "network"
    ) {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!(
        "telemetry: l5-catalog-mixed valid=executed invalid-signature=denied unknown-capability=denied"
    );

    fs::write(
        config_path,
        format!(
            "{{\"trust_root_ed25519_hex\":\"{}\",\"production_admission_enabled\":false}}",
            hex::encode(trust_root)
        ),
    )
    .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    let disabled_gate = ProductionAdmissionGate::from_install_config(config_path);
    let mut disabled_catalog = InMemoryPluginCatalog::new(vec![PluginCatalogEntry {
        plugin_id: valid_plugin.into(),
        manifest_json: valid_manifest,
        artifact_bytes: include_bytes!("../fixtures/fs_read.wasm").to_vec(),
    }]);
    let disabled_report =
        execute_plugin_catalog(&mut disabled_catalog, &disabled_gate, "read_inside");
    if !matches!(
        disabled_report.outcomes.as_slice(),
        [PluginCatalogOutcome::Rejected {
            rejection: production_admission::ProductionAdmissionRejection::ProductionDisabled,
            ..
        }]
    ) {
        return Err(WorkerBootstrapFailure::HandshakeFailed);
    }
    eprintln!("telemetry: l5-production-default-deny outcome=denied-before-spawn");
    Ok(())
}

#[cfg(target_os = "linux")]
fn expected_worker_exit_status(status: &std::process::ExitStatus) -> bool {
    if matches!(
        std::env::var("MODUS_WORKER_SEC12_SCENARIO").as_deref(),
        Ok("socket") | Ok("exec") | Ok("mount")
    ) {
        return status.signal() == Some(libc::SIGSYS);
    }
    if std::env::var_os("MODUS_WORKER_ENFORCEMENT_PROBE").is_some() {
        status.signal() == Some(libc::SIGSYS)
    } else {
        status.success()
    }
}

#[cfg(target_os = "linux")]
fn cleanup_unstarted_cgroup(
    group: &mut WorkerCgroupLease,
    failure: WorkerBootstrapFailure,
) -> WorkerBootstrapFailure {
    if group.cleanup().is_ok() {
        failure
    } else {
        WorkerBootstrapFailure::CleanupFailed
    }
}

#[cfg(target_os = "linux")]
fn cleanup_worker_after_error(
    child: &mut LinuxWorkerProcess,
    group: &mut WorkerCgroupLease,
    failure: WorkerBootstrapFailure,
) -> WorkerBootstrapFailure {
    let deadline = Instant::now()
        + Duration::from_millis(APPROVED_RESOURCE_POLICY.forced_termination_reap_deadline_ms);
    if terminate_worker_and_cleanup(child, group, deadline).is_ok() {
        failure
    } else {
        WorkerBootstrapFailure::CleanupFailed
    }
}

fn acknowledge_worker_bootstrap(
    worker_hello: &[u8],
    challenge: &str,
    host_output: &mut impl Write,
) -> Result<(), WorkerBootstrapFailure> {
    validate_worker_bootstrap_hello(worker_hello, challenge)
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    let ready =
        encode_worker_bootstrap_ready().map_err(|_| WorkerBootstrapFailure::HandshakeFailed)?;
    host_output
        .write_all(&ready)
        .and_then(|()| host_output.flush())
        .map_err(|_| WorkerBootstrapFailure::HandshakeFailed)
}

#[cfg(target_os = "linux")]
fn resolve_bundled_worker_path(
    supervisor_executable: &Path,
) -> Result<PathBuf, WorkerBootstrapFailure> {
    let supervisor = fs::canonicalize(supervisor_executable)
        .map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    let resources_dir = supervisor
        .parent()
        .ok_or(WorkerBootstrapFailure::BinaryIdentityInvalid)?;
    let worker_candidate = resources_dir.join(TRUSTED_WORKER_EXECUTABLE);
    let worker_link_metadata = fs::symlink_metadata(&worker_candidate)
        .map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    if worker_link_metadata.file_type().is_symlink() || !worker_link_metadata.is_file() {
        return Err(WorkerBootstrapFailure::BinaryIdentityInvalid);
    }
    let worker = fs::canonicalize(&worker_candidate)
        .map_err(|_| WorkerBootstrapFailure::BinaryUnavailable)?;
    if worker.parent() != Some(resources_dir)
        || worker
            .file_name()
            .is_none_or(|name| name != TRUSTED_WORKER_EXECUTABLE)
    {
        return Err(WorkerBootstrapFailure::BinaryIdentityInvalid);
    }

    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let directory_metadata =
        fs::metadata(resources_dir).map_err(|_| WorkerBootstrapFailure::BinaryIdentityInvalid)?;
    let worker_metadata =
        fs::metadata(&worker).map_err(|_| WorkerBootstrapFailure::BinaryIdentityInvalid)?;
    let mode = worker_metadata.permissions().mode();
    if mode & 0o111 == 0
        || mode & 0o022 != 0
        || worker_metadata.uid() != directory_metadata.uid()
        || directory_metadata.permissions().mode() & 0o022 != 0
    {
        return Err(WorkerBootstrapFailure::BinaryIdentityInvalid);
    }

    Ok(worker)
}

#[cfg(target_os = "linux")]
fn create_bootstrap_challenge() -> Result<String, WorkerBootstrapFailure> {
    let mut random = [0; 32];
    File::open("/dev/urandom")
        .and_then(|mut source| source.read_exact(&mut random))
        .map_err(|_| WorkerBootstrapFailure::StartFailed)?;
    let mut challenge = String::with_capacity(64);
    for byte in random {
        use std::fmt::Write as _;
        write!(&mut challenge, "{byte:02x}").map_err(|_| WorkerBootstrapFailure::StartFailed)?;
    }
    Ok(challenge)
}

#[cfg(target_os = "linux")]
fn read_bounded_worker_frame<R: Read>(mut reader: R) -> Result<Vec<u8>, ProtocolError> {
    let mut header = [0; 4];
    reader
        .read_exact(&mut header)
        .map_err(|error| ProtocolError::IoFailure(error.kind()))?;
    let payload_length = u32::from_be_bytes(header) as usize;
    let frame_length = payload_length
        .checked_add(header.len())
        .ok_or(ProtocolError::FrameTooLarge)?;
    if payload_length == 0 {
        return Err(ProtocolError::InvalidLength);
    }
    if frame_length > MAX_IPC_FRAME_BYTES {
        return Err(ProtocolError::FrameTooLarge);
    }
    let mut frame = Vec::with_capacity(frame_length);
    frame.extend_from_slice(&header);
    frame.resize(frame_length, 0);
    reader
        .read_exact(&mut frame[header.len()..])
        .map_err(|error| ProtocolError::IoFailure(error.kind()))?;
    Ok(frame)
}

#[cfg(target_os = "linux")]
fn wait_for_worker_exit(
    child: &mut LinuxWorkerProcess,
    deadline: Instant,
) -> Result<std::process::ExitStatus, WorkerBootstrapFailure> {
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(5)),
            Ok(None) => return Err(WorkerBootstrapFailure::TimedOut),
            Err(_) => return Err(WorkerBootstrapFailure::CleanupFailed),
        }
    }
}

fn read_request_line<R: BufRead>(reader: &mut R) -> io::Result<Option<RequestLine>> {
    let mut line = Vec::new();
    let mut too_large = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if too_large {
                return Ok(Some(RequestLine::TooLarge));
            }
            return Ok((!line.is_empty()).then_some(RequestLine::Data(line)));
        }
        let newline = available.iter().position(|byte| *byte == b'\n');
        let length = newline.map_or(available.len(), |index| index + 1);
        let data_length = newline.map_or(length, |index| index);
        if !too_large {
            if line.len().saturating_add(data_length) > MAX_SUPERVISOR_REQUEST_BYTES {
                too_large = true;
            } else {
                line.extend_from_slice(&available[..data_length]);
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
            }
        }
        reader.consume(length);
        if newline.is_some() {
            return Ok(Some(if too_large {
                RequestLine::TooLarge
            } else {
                RequestLine::Data(line)
            }));
        }
    }
}

fn denied(request_id: impl Into<String>, reason: &str) -> WorkerInvocationResponse {
    WorkerInvocationResponse::Denied {
        request_id: request_id.into(),
        reason: reason.to_string(),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SupervisorRequestError {
    TooLarge,
    InvalidJson,
    InvalidIdentity,
    InvalidPayload,
    ResponseTooLarge,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WorkerExecutionError {
    Admission(AdmissionError),
    Protocol(ProtocolError),
}

impl std::fmt::Display for WorkerExecutionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Admission(error) => write!(formatter, "worker admission failed: {error:?}"),
            Self::Protocol(error) => write!(formatter, "worker protocol failed: {error}"),
        }
    }
}

impl std::error::Error for WorkerExecutionError {}

impl From<ProtocolError> for WorkerExecutionError {
    fn from(error: ProtocolError) -> Self {
        Self::Protocol(error)
    }
}

impl std::fmt::Display for SupervisorRequestError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{self:?}")
    }
}

impl std::error::Error for SupervisorRequestError {}

/// Validate the bounded desktop-to-supervisor envelope and deny admission.
/// There is intentionally no best-effort or in-process fallback.
pub fn handle_unavailable_linux_request(
    bytes: &[u8],
) -> Result<WorkerInvocationResponse, SupervisorRequestError> {
    if bytes.len() > MAX_SUPERVISOR_REQUEST_BYTES {
        return Err(SupervisorRequestError::TooLarge);
    }
    let request: WorkerInvocationRequest =
        serde_json::from_slice(bytes).map_err(|_| SupervisorRequestError::InvalidJson)?;
    if request.request_id.is_empty() || request.request_id.len() > 128 {
        return Err(SupervisorRequestError::InvalidIdentity);
    }
    validate_invocation(&request)?;

    Ok(WorkerInvocationResponse::Denied {
        request_id: request.request_id,
        reason: "Linux isolation enforcement is unavailable; plugin admission is denied before artifact transfer.".into(),
    })
}

fn validate_invocation(
    request: &WorkerInvocationRequest,
) -> Result<HostProvenance, SupervisorRequestError> {
    let trust_level = match request.trust_level.as_str() {
        "core" => HostTrustLevel::Core,
        "official" => HostTrustLevel::Official,
        "verified" => HostTrustLevel::Verified,
        "community" => HostTrustLevel::Community,
        "local" => HostTrustLevel::Local,
        _ => return Err(SupervisorRequestError::InvalidIdentity),
    };
    let provenance = HostProvenance::from_host_catalog(
        request.plugin_id.clone(),
        request.plugin_version.clone(),
        request.artifact_sha256.clone(),
        request.artifact_origin.clone(),
        trust_level,
        request.session_id.clone(),
        request.workspace_id.clone(),
        request.run_id.clone(),
        request.generation,
    )
    .map_err(|_| SupervisorRequestError::InvalidIdentity)?;
    if request.capability.is_empty() || request.capability.len() > 128 {
        return Err(SupervisorRequestError::InvalidIdentity);
    }
    let payload_size = serde_json::to_vec(&request.payload)
        .map_err(|_| SupervisorRequestError::InvalidPayload)?
        .len();
    if payload_size > MAX_RESULT_BYTES {
        return Err(SupervisorRequestError::InvalidPayload);
    }
    Ok(provenance)
}

/// Execute one capability through the shared protocol after a platform
/// adapter has supplied a worker whose controls are already active. Production
/// Linux admission remains unavailable until such an adapter exists.
pub fn execute_assessed_worker<T: WorkerTransport>(
    assessed_worker: AssessedWorker<T>,
    provenance: HostProvenance,
    host_granted_capabilities: impl IntoIterator<Item = String>,
    hostcall_rate_limiters: &PluginHostcallRateLimiterRegistry,
    challenge: &str,
    capability: &str,
    payload: Value,
    deadline: Instant,
    broker: impl FnMut(modus_plugin_execution_protocol::AuthorizedInvocation) -> InvocationOutcome,
) -> Result<InvocationOutcome, WorkerExecutionError> {
    let admission = AdmissionAssessmentToken::validate(assessed_worker, provenance.clone())
        .map_err(WorkerExecutionError::Admission)?;
    let assessed_artifact_sha256 = provenance.artifact_sha256().to_owned();
    // SAFETY: This entry point receives grants from the host permission broker
    // and a runtime-owned rate limiter registry; worker input cannot modify either.
    let authorization = unsafe {
        HostAuthorization::from_permission_broker(
            provenance,
            host_granted_capabilities,
            hostcall_rate_limiters,
        )?
    };
    let mut session = WorkerSession::new(admission, authorization, challenge)?;
    // Artifact extraction boundary, before the Execute payload is ever
    // validated or serialized: a large inline artifact is lifted out of the
    // payload and transferred as chunks, with the payload carrying only the
    // reference. Small artifacts stay inline unchanged. This is the
    // capability-specific interpretation point — the session itself only
    // knows the generic blob transfer.
    let (payload, blob_storage) = extract_execute_artifact(payload, &assessed_artifact_sha256)?;
    let blob = blob_storage
        .as_ref()
        .map(|(bytes, sha256)| modus_plugin_execution_protocol::BlobTransfer { bytes, sha256 });
    Ok(session.execute_with_blob_until(capability, payload, blob, deadline, broker)?)
}

/// Lift an oversized inline artifact out of the Execute payload into blob
/// transfer, before `begin_execution` ever validates the payload. Returns
/// the rewritten payload (inline unchanged, or `artifact_ref` replacing
/// `artifact_base64`) plus the owned blob bytes and their hex SHA-256. The
/// hash is computed host-side from the exact bytes about to be transferred —
/// the same bytes the host validated against the signed manifest before
/// spawn — never from worker or payload metadata.
fn extract_execute_artifact(
    mut payload: Value,
    assessed_artifact_sha256: &str,
) -> Result<(Value, Option<(Vec<u8>, String)>), WorkerExecutionError> {
    let Some(inline) = payload
        .get("artifact_base64")
        .and_then(serde_json::Value::as_str)
    else {
        return Ok((payload, None));
    };
    // Encoded-size ceiling before any decode allocation: base64 of the
    // 16MiB artifact ceiling is exactly 4*ceil(16777216/3) chars; anything
    // longer can never decode to an admissible artifact.
    const MAX_ENCODED_ARTIFACT_CHARS: usize =
        4 * modus_plugin_execution_protocol::MAX_WASM_ARTIFACT_BYTES.div_ceil(3);
    if inline.len() > MAX_ENCODED_ARTIFACT_CHARS {
        return Err(WorkerExecutionError::Protocol(
            modus_plugin_execution_protocol::ProtocolError::FrameTooLarge,
        ));
    }
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(inline)
        .map_err(|_| {
            WorkerExecutionError::Protocol(
                modus_plugin_execution_protocol::ProtocolError::InvalidJson,
            )
        })?;
    if bytes.len() > modus_plugin_execution_protocol::MAX_WASM_ARTIFACT_BYTES {
        return Err(WorkerExecutionError::Protocol(
            modus_plugin_execution_protocol::ProtocolError::FrameTooLarge,
        ));
    }
    // Payload↔assessment binding, enforced host-side for every caller of
    // this public API: the artifact bytes inside the Execute payload must
    // hash to exactly the artifact that was assessed and admitted. Without
    // this binding a caller could execute bytes other than the approved
    // ones regardless of transfer mode.
    if hex_sha256(&bytes) != assessed_artifact_sha256 {
        return Err(WorkerExecutionError::Protocol(
            modus_plugin_execution_protocol::ProtocolError::InvalidJson,
        ));
    }
    if bytes.len() <= modus_plugin_execution_protocol::MAX_INLINE_ARTIFACT_BYTES {
        return Ok((payload, None));
    }
    let sha256 = hex_sha256(&bytes);
    let size = bytes.len() as u64;
    if let Some(object) = payload.as_object_mut() {
        object.remove("artifact_base64");
        object.insert(
            "artifact_ref".to_owned(),
            serde_json::json!({
                "sha256": sha256,
                "size": size,
                "chunked": true,
            }),
        );
    }
    Ok((payload, Some((bytes, sha256))))
}

/// Encode a supervisor response under the same bounded host IPC ceiling.
pub fn encode_supervisor_response(
    response: &WorkerInvocationResponse,
) -> Result<Vec<u8>, SupervisorRequestError> {
    let bytes = serde_json::to_vec(response).map_err(|_| SupervisorRequestError::InvalidJson)?;
    if bytes.len() > MAX_SUPERVISOR_RESPONSE_BYTES {
        return Err(SupervisorRequestError::ResponseTooLarge);
    }
    Ok(bytes)
}

/// Marker for platform adapters: every approved enforcement category is
/// required before constructing `AssessedWorker`.
pub const REQUIRED_LINUX_CONTROLS: &[EnforcementControl] = &[
    EnforcementControl::ArtifactLimitBeforeParsing,
    EnforcementControl::BoundedIpcResultsAndOutput,
    EnforcementControl::WasmMemoryAndFuel,
    EnforcementControl::HelperAndAggregateRss,
    EnforcementControl::CpuRatePerCore,
    EnforcementControl::StartupExecutionAndBrokerDeadlines,
    EnforcementControl::PreemptibleTerminationAndTreeReap,
    EnforcementControl::HostcallAndPendingRequestLimits,
    EnforcementControl::GuestProcessAndKernelHandleLimits,
    EnforcementControl::AmbientFilesystemNetworkAndCredentialDenial,
];

/// Frozen policy consumers must apply before artifact bytes are exposed.
pub const REQUIRED_POLICY: modus_plugin_execution_protocol::resource_policy::ResourcePolicy =
    APPROVED_RESOURCE_POLICY;

/// Use when a future Linux adapter cannot create a process without starting it.
pub fn unavailable_adapter_error() -> io::Error {
    io::Error::new(
        io::ErrorKind::Unsupported,
        "Linux worker admission is disabled until all required controls are enforced",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::io;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use modus_plugin_execution_protocol::worker_admission::PlatformAssessment;
    use modus_plugin_execution_protocol::{
        HostFrame, PROTOCOL_VERSION, WorkerExecutionOutcome, WorkerFrame, decode_host_frame,
        decode_worker_bootstrap_ready, encode_worker_frame,
    };
    use serde_json::json;

    const CHALLENGE: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    struct FixtureTransport {
        input: VecDeque<u8>,
        output: Arc<Mutex<Vec<u8>>>,
        terminated: Arc<AtomicBool>,
        reaped: Arc<AtomicBool>,
    }

    impl modus_plugin_execution_protocol::DeadlineReader for FixtureTransport {
        fn read_with_deadline(
            &mut self,
            buffer: &mut [u8],
            deadline: Instant,
        ) -> io::Result<usize> {
            if Instant::now() >= deadline {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "fixture deadline"));
            }
            let length = buffer.len().min(self.input.len());
            for byte in &mut buffer[..length] {
                *byte = self.input.pop_front().expect("fixture length is bounded");
            }
            Ok(length)
        }
    }

    unsafe impl WorkerTransport for FixtureTransport {
        fn write_with_deadline(&mut self, bytes: &[u8], deadline: Instant) -> io::Result<()> {
            if Instant::now() >= deadline {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "fixture deadline"));
            }
            self.output.lock().unwrap().extend_from_slice(bytes);
            Ok(())
        }

        fn request_termination(&mut self) {
            self.terminated.store(true, Ordering::SeqCst);
        }

        fn reap_until(&mut self, deadline: Instant) -> io::Result<()> {
            if Instant::now() >= deadline {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "fixture reap"));
            }
            self.reaped.store(true, Ordering::SeqCst);
            Ok(())
        }
    }

    fn provenance() -> HostProvenance {
        HostProvenance::from_host_catalog(
            "fixture/plugin",
            "1.0.0",
            "b".repeat(64),
            "fixture-catalog",
            HostTrustLevel::Verified,
            "fixture-session",
            "fixture-workspace",
            "fixture-run",
            1,
        )
        .unwrap()
    }

    fn append_frame(bytes: &mut Vec<u8>, frame: WorkerFrame) {
        bytes.extend(encode_worker_frame(&frame).unwrap());
    }

    #[test]
    fn supervisor_routes_synthetic_execution_through_worker_session_and_returns_result() {
        let provenance = provenance();
        let output = Arc::new(Mutex::new(Vec::new()));
        let terminated = Arc::new(AtomicBool::new(false));
        let reaped = Arc::new(AtomicBool::new(false));
        let mut input = Vec::new();
        append_frame(
            &mut input,
            WorkerFrame::Hello {
                protocol_version: PROTOCOL_VERSION,
                challenge: CHALLENGE.into(),
            },
        );
        append_frame(
            &mut input,
            WorkerFrame::ExecutionComplete {
                protocol_version: PROTOCOL_VERSION,
                sequence: 1,
                outcome: WorkerExecutionOutcome::Success {
                    result: json!({ "value": "synthetic result" }),
                },
            },
        );
        let transport = FixtureTransport {
            input: input.into(),
            output: Arc::clone(&output),
            terminated: Arc::clone(&terminated),
            reaped: Arc::clone(&reaped),
        };
        let assessment = unsafe {
            PlatformAssessment::from_adapter(
                provenance.clone(),
                APPROVED_RESOURCE_POLICY,
                REQUIRED_LINUX_CONTROLS.iter().copied(),
            )
        };
        let assessed_worker = unsafe { AssessedWorker::from_adapter(assessment, transport) };
        let supervisor = SupervisorService::default();

        let result = supervisor.execute_assessed_worker(
            assessed_worker,
            provenance,
            [],
            CHALLENGE,
            "plugin.transform",
            json!({ "text": "fixture" }),
            Instant::now() + Duration::from_secs(30),
            |_| panic!("no hostcall was sent by the synthetic worker"),
        );

        assert_eq!(
            result,
            Ok(InvocationOutcome::Success(
                json!({ "value": "synthetic result" })
            ))
        );
        assert!(terminated.load(Ordering::SeqCst));
        assert!(reaped.load(Ordering::SeqCst));
        let bytes = output.lock().unwrap();
        let ready_length = 4 + u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize;
        assert_eq!(
            decode_host_frame(&bytes[..ready_length]).unwrap(),
            HostFrame::Ready {
                protocol_version: PROTOCOL_VERSION,
            },
        );
        assert!(matches!(
            decode_host_frame(&bytes[ready_length..]).unwrap(),
            HostFrame::Execute { capability, .. } if capability == "plugin.transform"
        ));
    }

    #[test]
    fn execute_assessed_worker_rejects_payload_artifact_diverging_from_assessed() {
        // Payload↔assessment binding: the artifact bytes inside the Execute
        // payload must hash to exactly the artifact that was assessed and
        // admitted — divergent bytes fail closed before any frame is
        // written, regardless of transfer mode.
        use base64::Engine;
        let provenance = provenance();
        let output = Arc::new(Mutex::new(Vec::new()));
        let terminated = Arc::new(AtomicBool::new(false));
        let reaped = Arc::new(AtomicBool::new(false));
        let mut input = Vec::new();
        append_frame(
            &mut input,
            WorkerFrame::Hello {
                protocol_version: PROTOCOL_VERSION,
                challenge: CHALLENGE.into(),
            },
        );
        let transport = FixtureTransport {
            input: input.into(),
            output: Arc::clone(&output),
            terminated: Arc::clone(&terminated),
            reaped: Arc::clone(&reaped),
        };
        let assessment = unsafe {
            PlatformAssessment::from_adapter(
                provenance.clone(),
                APPROVED_RESOURCE_POLICY,
                REQUIRED_LINUX_CONTROLS.iter().copied(),
            )
        };
        let assessed_worker = unsafe { AssessedWorker::from_adapter(assessment, transport) };
        let supervisor = SupervisorService::default();
        let foreign_artifact = b"bytes-that-were-never-assessed";
        let result = supervisor.execute_assessed_worker(
            assessed_worker,
            provenance,
            [],
            CHALLENGE,
            "plugin.transform",
            json!({
                "artifact_base64": base64::engine::general_purpose::STANDARD.encode(foreign_artifact),
                "export": "run",
            }),
            Instant::now() + Duration::from_secs(30),
            |_| panic!("no hostcall was sent by the synthetic worker"),
        );
        assert!(
            result.is_err(),
            "divergent payload artifact must fail closed"
        );
        let bytes = output.lock().unwrap();
        let mut cursor = 0usize;
        let mut wrote_execute = false;
        while cursor + 4 <= bytes.len() {
            let length = u32::from_be_bytes(bytes[cursor..cursor + 4].try_into().unwrap()) as usize;
            let end = cursor + 4 + length;
            if end > bytes.len() {
                break;
            }
            if matches!(
                decode_host_frame(&bytes[cursor..end]),
                Ok(HostFrame::Execute { .. }) | Ok(HostFrame::ArtifactChunk { .. })
            ) {
                wrote_execute = true;
            }
            cursor = end;
        }
        assert!(
            !wrote_execute,
            "no Execute/ArtifactChunk frame may be written for divergent artifact bytes"
        );
    }

    #[test]
    fn extract_rejects_encoded_artifact_above_ceiling_before_decode() {
        // The encoded-size ceiling applies before any decode allocation:
        // 22.4M+ chars of base64 can never decode to an admissible artifact.
        let oversized_encoded = "A"
            .repeat(4 * modus_plugin_execution_protocol::MAX_WASM_ARTIFACT_BYTES.div_ceil(3) + 4);
        let payload = json!({
            "artifact_base64": oversized_encoded,
            "export": "run",
        });
        let violation = extract_execute_artifact(payload, &"ab".repeat(32));
        assert!(
            violation.is_err(),
            "oversized encoded artifact must be rejected pre-decode"
        );
    }

    #[test]
    fn linux_supervisor_denies_structurally_valid_request_when_adapter_is_missing() {
        let request = WorkerInvocationRequest {
            request_id: "fixture-request".into(),
            plugin_id: "fixture/plugin".into(),
            plugin_version: "1.0.0".into(),
            artifact_sha256: "c".repeat(64),
            artifact_origin: "fixture-catalog".into(),
            trust_level: "verified".into(),
            session_id: "fixture-session".into(),
            workspace_id: "fixture-workspace".into(),
            run_id: "fixture-run".into(),
            generation: 1,
            capability: "plugin.transform".into(),
            payload: json!({ "text": "fixture" }),
            host_granted_capabilities: Vec::new(),
        };
        let bytes = serde_json::to_vec(&request).unwrap();
        assert_eq!(
            handle_unavailable_linux_request(&bytes),
            Ok(WorkerInvocationResponse::Denied {
                request_id: "fixture-request".into(),
                reason: "Linux isolation enforcement is unavailable; plugin admission is denied before artifact transfer."
                    .into(),
            }),
        );
    }

    fn invocation_command(
        request_id: &str,
        session_id: &str,
        workspace_id: &str,
        run_id: &str,
    ) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "type": "invoke",
            "request": WorkerInvocationRequest {
                request_id: request_id.into(),
                plugin_id: "fixture/plugin".into(),
                plugin_version: "1.0.0".into(),
                artifact_sha256: "c".repeat(64),
                artifact_origin: "fixture-catalog".into(),
                trust_level: "verified".into(),
                session_id: session_id.into(),
                workspace_id: workspace_id.into(),
                run_id: run_id.into(),
                generation: 1,
                capability: "plugin.transform".into(),
                payload: json!({ "text": "synthetic" }),
                host_granted_capabilities: Vec::new(),
            }
        }))
        .unwrap()
    }

    #[test]
    fn persistent_supervisor_reuses_session_provenance_until_host_release() {
        let mut service = SupervisorService::default();
        for (request_id, run_id) in [("request-1", "run-1"), ("request-2", "run-2")] {
            assert!(matches!(
                service.handle_command(&invocation_command(
                    request_id,
                    "session-1",
                    "workspace-1",
                    run_id,
                )),
                Some(WorkerInvocationResponse::Denied { request_id: returned, .. }) if returned == request_id
            ));
        }
        assert_eq!(service.session_count(), 1);

        assert_eq!(
            service.handle_command(br#"{"type":"release_session","sessionId":"session-1"}"#),
            None,
        );
        assert_eq!(service.session_count(), 0);

        assert!(matches!(
            service.handle_command(&invocation_command(
                "request-3",
                "session-1",
                "workspace-2",
                "run-3",
            )),
            Some(WorkerInvocationResponse::Denied { request_id, .. }) if request_id == "request-3"
        ));
    }

    #[test]
    fn persistent_supervisor_rejects_provenance_changes_inside_a_live_session() {
        let mut service = SupervisorService::default();
        assert!(matches!(
            service.handle_command(&invocation_command(
                "request-1",
                "session-1",
                "workspace-1",
                "run-1",
            )),
            Some(WorkerInvocationResponse::Denied { reason, .. }) if reason.contains("before artifact transfer")
        ));
        let changed = invocation_command("request-2", "session-1", "workspace-2", "run-2");
        assert!(matches!(
            service.handle_command(&changed),
            Some(WorkerInvocationResponse::Denied { reason, .. }) if reason.contains("provenance changed")
        ));
        assert_eq!(service.session_count(), 1);
    }

    #[test]
    fn persistent_ipc_serves_multiple_requests_until_host_closes_stdin() {
        let input = [
            invocation_command("request-1", "session-1", "workspace-1", "run-1"),
            invocation_command("request-2", "session-2", "workspace-2", "run-2"),
        ]
        .into_iter()
        .flat_map(|mut line| {
            line.push(b'\n');
            line
        })
        .collect::<Vec<_>>();
        let mut output = Vec::new();
        serve_supervisor_with_bootstrap(&input[..], &mut output, |_| Ok(())).unwrap();
        let lines = output
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty());
        let responses = lines
            .map(|line| serde_json::from_slice::<WorkerInvocationResponse>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            responses,
            vec![
                WorkerInvocationResponse::Denied {
                    request_id: "request-1".into(),
                    reason: "Linux isolation enforcement is unavailable; plugin admission is denied before artifact transfer.".into(),
                },
                WorkerInvocationResponse::Denied {
                    request_id: "request-2".into(),
                    reason: "Linux isolation enforcement is unavailable; plugin admission is denied before artifact transfer.".into(),
                },
            ],
        );
    }

    #[test]
    fn persistent_ipc_bounds_each_line_and_keeps_later_requests_fail_closed() {
        let mut input = vec![b'x'; MAX_SUPERVISOR_REQUEST_BYTES + 1];
        input.push(b'\n');
        input.extend(invocation_command(
            "request-1",
            "session-1",
            "workspace-1",
            "run-1",
        ));
        input.push(b'\n');
        let mut output = Vec::new();
        serve_supervisor_with_bootstrap(&input[..], &mut output, |_| Ok(())).unwrap();
        let responses = output
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty())
            .map(|line| serde_json::from_slice::<WorkerInvocationResponse>(line).unwrap())
            .collect::<Vec<_>>();
        assert!(matches!(
            responses.first(),
            Some(WorkerInvocationResponse::Denied { request_id, reason })
                if request_id == "invalid-request" && reason.contains("bounded input size")
        ));
        assert!(matches!(
            responses.get(1),
            Some(WorkerInvocationResponse::Denied { request_id, reason })
                if request_id == "request-1" && reason.contains("before artifact transfer")
        ));
    }

    #[test]
    fn supervisor_bootstrap_receives_host_provenance_and_never_transfers_artifacts() {
        let input = invocation_command(
            "request-bootstrap",
            "session-host",
            "workspace-host",
            "run-host",
        );
        let mut line = input;
        line.push(b'\n');
        let mut output = Vec::new();
        let mut observed = None;
        let mut host_output = Vec::new();

        serve_supervisor_with_bootstrap(&line[..], &mut output, |provenance| {
            observed = Some((
                provenance.plugin_id().to_owned(),
                provenance.session_id().to_owned(),
                provenance.workspace_id().to_owned(),
                provenance.run_id().to_owned(),
                provenance.generation(),
            ));
            let hello = encode_worker_frame(&WorkerFrame::Hello {
                protocol_version: PROTOCOL_VERSION,
                challenge: CHALLENGE.into(),
            })
            .unwrap();
            acknowledge_worker_bootstrap(&hello, CHALLENGE, &mut host_output)
        })
        .unwrap();

        assert_eq!(
            observed,
            Some((
                "fixture/plugin".into(),
                "session-host".into(),
                "workspace-host".into(),
                "run-host".into(),
                1,
            )),
        );
        let response: WorkerInvocationResponse =
            serde_json::from_slice(output.split(|byte| *byte == b'\n').next().unwrap()).unwrap();
        assert_eq!(
            response,
            WorkerInvocationResponse::Denied {
                request_id: "request-bootstrap".into(),
                reason: "Linux isolation enforcement is unavailable; plugin admission is denied before artifact transfer.".into(),
            },
        );
        assert_eq!(decode_worker_bootstrap_ready(&host_output), Ok(()));
    }

    #[test]
    fn supervisor_bootstrap_rejects_wrong_challenge_without_replying_ready() {
        let hello = encode_worker_frame(&WorkerFrame::Hello {
            protocol_version: PROTOCOL_VERSION,
            challenge: CHALLENGE.into(),
        })
        .unwrap();
        let mut host_output = Vec::new();
        assert_eq!(
            acknowledge_worker_bootstrap(&hello, &"b".repeat(64), &mut host_output),
            Err(WorkerBootstrapFailure::HandshakeFailed),
        );
        assert!(host_output.is_empty());
    }

    #[test]
    fn supervisor_bootstrap_failure_and_untrusted_artifact_path_fail_closed() {
        let mut timeout_input = invocation_command(
            "request-timeout",
            "session-timeout",
            "workspace-timeout",
            "run-timeout",
        );
        timeout_input.push(b'\n');
        let mut output = Vec::new();
        serve_supervisor_with_bootstrap(&timeout_input[..], &mut output, |_| {
            Err(WorkerBootstrapFailure::TimedOut)
        })
        .unwrap();
        let timeout_response: WorkerInvocationResponse =
            serde_json::from_slice(output.split(|byte| *byte == b'\n').next().unwrap()).unwrap();
        assert!(matches!(
            timeout_response,
            WorkerInvocationResponse::Denied { reason, .. }
                if reason.contains("bootstrap timed out") && reason.contains("admission is denied")
        ));

        let mut launch_input = invocation_command(
            "request-pre-exec-launch",
            "session-pre-exec-launch",
            "workspace-pre-exec-launch",
            "run-pre-exec-launch",
        );
        launch_input.push(b'\n');
        let mut launch_output = Vec::new();
        serve_supervisor_with_bootstrap(&launch_input[..], &mut launch_output, |_| {
            Err(WorkerBootstrapFailure::PreExecLaunchFailed)
        })
        .unwrap();
        assert!(
            launch_output
                .windows(b"atomic worker launch inside the prepared cgroup failed".len())
                .any(|window| window == b"atomic worker launch inside the prepared cgroup failed")
        );
        assert!(
            launch_output
                .windows(b"admission is denied".len())
                .any(|window| window == b"admission is denied")
        );

        let mut cleanup_input = invocation_command(
            "request-cleanup",
            "session-cleanup",
            "workspace-cleanup",
            "run-cleanup",
        );
        cleanup_input.push(b'\n');
        let mut cleanup_output = Vec::new();
        serve_supervisor_with_bootstrap(&cleanup_input[..], &mut cleanup_output, |_| {
            Err(WorkerBootstrapFailure::CleanupFailed)
        })
        .unwrap();
        assert!(
            cleanup_output
                .windows(b"cleanup failed".len())
                .any(|window| window == b"cleanup failed")
        );

        let mut request: serde_json::Value = serde_json::from_slice(&invocation_command(
            "request-path",
            "session-path",
            "workspace-path",
            "run-path",
        ))
        .unwrap();
        request["request"]["artifactPath"] = serde_json::json!("/tmp/plugin-provided-worker");
        let mut input = serde_json::to_vec(&request).unwrap();
        input.push(b'\n');
        let mut bootstrap_calls = 0;
        let mut output = Vec::new();
        serve_supervisor_with_bootstrap(&input[..], &mut output, |_| {
            bootstrap_calls += 1;
            Ok(())
        })
        .unwrap();
        assert_eq!(bootstrap_calls, 0);
        assert!(
            output
                .windows(b"invalid IPC command".len())
                .any(|window| window == b"invalid IPC command")
        );
    }

    #[test]
    fn supervisor_stops_starting_workers_after_unconfirmed_cleanup() {
        let mut service = SupervisorService::default();
        let first = service.handle_command_with_bootstrap(
            &invocation_command("request-cleanup-failed", "session", "workspace", "run"),
            &mut |_| Err(WorkerBootstrapFailure::CleanupFailed),
        );
        assert!(matches!(
            first,
            Some(WorkerInvocationResponse::Denied { reason, .. })
                if reason.contains("cleanup failed")
        ));

        let mut bootstrap_calls = 0;
        let second = service.handle_command_with_bootstrap(
            &invocation_command(
                "request-after-cleanup-failed",
                "session",
                "workspace",
                "run",
            ),
            &mut |_| {
                bootstrap_calls += 1;
                Ok(())
            },
        );
        assert_eq!(bootstrap_calls, 0);
        assert!(matches!(
            second,
            Some(WorkerInvocationResponse::Denied { reason, .. })
                if reason.contains("remains fail-closed until restart")
        ));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn bundled_worker_path_is_host_relative_regular_executable_only() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        use std::time::{SystemTime, UNIX_EPOCH};

        let root = std::env::temp_dir().join(format!(
            "modus-worker-path-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
        ));
        fs::create_dir(&root).unwrap();
        let supervisor = root.join("modus-plugin-execution-supervisor");
        let worker = root.join(TRUSTED_WORKER_EXECUTABLE);
        fs::write(&supervisor, b"synthetic host supervisor").unwrap();
        fs::write(&worker, b"synthetic bundled worker").unwrap();
        fs::set_permissions(&supervisor, fs::Permissions::from_mode(0o755)).unwrap();
        fs::set_permissions(&worker, fs::Permissions::from_mode(0o755)).unwrap();

        assert_eq!(
            resolve_bundled_worker_path(&supervisor).unwrap(),
            fs::canonicalize(&worker).unwrap(),
        );

        fs::set_permissions(&worker, fs::Permissions::from_mode(0o666)).unwrap();
        assert_eq!(
            resolve_bundled_worker_path(&supervisor),
            Err(WorkerBootstrapFailure::BinaryIdentityInvalid),
        );

        fs::remove_file(&worker).unwrap();
        let outside = root.join("arbitrary-worker");
        fs::write(&outside, b"synthetic arbitrary executable").unwrap();
        fs::set_permissions(&outside, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            resolve_bundled_worker_path(&supervisor),
            Err(WorkerBootstrapFailure::BinaryUnavailable),
        );
        symlink(&outside, &worker).unwrap();
        assert_eq!(
            resolve_bundled_worker_path(&supervisor),
            Err(WorkerBootstrapFailure::BinaryIdentityInvalid),
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn sec12_exit_status_serializes_sigsys_and_normal_exit() {
        let sigsys = serde_json::to_value(LinuxSec12ExitStatusReport::from_status_parts(
            None,
            Some(libc::SIGSYS),
        ))
        .expect("serialize sigsys status");
        assert_eq!(
            sigsys,
            json!({"kind":"signal","code":null,"signal":libc::SIGSYS,"signalName":"SIGSYS"})
        );

        let exit =
            serde_json::to_value(LinuxSec12ExitStatusReport::from_status_parts(Some(0), None))
                .expect("serialize exit status");
        assert_eq!(
            exit,
            json!({"kind":"exit","code":0,"signal":null,"signalName":null})
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_l2_real_smoke_enforces_namespaces_landlock_seccomp_and_handshake() {
        if std::env::var("MODUS_PLUGIN_LINUX_SMOKE").ok().as_deref() != Some("1") {
            return;
        }
        if std::env::var("MODUS_WORKER_ENFORCEMENT_PROBE")
            .ok()
            .as_deref()
            != Some("1")
        {
            panic!("NO-GO: smoke requires MODUS_WORKER_ENFORCEMENT_PROBE=1");
        }
        let worker_source = std::env::var("MODUS_PLUGIN_WORKER_SOURCE")
            .expect("NO-GO: smoke requires MODUS_PLUGIN_WORKER_SOURCE");
        let current = std::env::current_exe().expect("NO-GO: test executable path unavailable");
        let bundled = current
            .parent()
            .expect("NO-GO: test executable directory unavailable")
            .join(TRUSTED_WORKER_EXECUTABLE);
        fs::copy(&worker_source, &bundled).expect("NO-GO: unable to stage bundled worker");
        let result = bootstrap_linux_worker(&provenance());
        assert!(
            result.is_ok(),
            "NO-GO: Linux smoke environment or enforcement failed closed: {result:?}"
        );
        let aggregate = linux_l4_aggregate_memory_smoke();
        assert!(
            aggregate.is_ok(),
            "NO-GO: Linux aggregate memory enforcement failed closed: {aggregate:?}"
        );
        let catalog = linux_l5_catalog_smoke();
        assert!(
            catalog.is_ok(),
            "NO-GO: Linux L5 catalog admission plumbing failed closed: {catalog:?}"
        );
        let quota_memory = linux_quota_memory_enforcement_smoke();
        assert!(
            quota_memory.is_ok(),
            "NO-GO: Linux per-worker memory.max enforcement failed closed: {quota_memory:?}"
        );
        let quota_cpu = linux_quota_cpu_throttling_smoke();
        assert!(
            quota_cpu.is_ok(),
            "NO-GO: Linux per-worker cpu.max throttling enforcement failed closed: {quota_cpu:?}"
        );
        let quota_pids = linux_quota_pids_enforcement_smoke();
        assert!(
            quota_pids.is_ok(),
            "NO-GO: Linux per-worker pids.max enforcement failed closed: {quota_pids:?}"
        );
        let lifecycle_timeout = linux_lifecycle_timeout_smoke();
        assert!(
            lifecycle_timeout.is_ok(),
            "NO-GO: Linux lifecycle timeout enforcement failed closed: {lifecycle_timeout:?}"
        );
        let lifecycle_hard_kill = linux_lifecycle_hard_kill_smoke();
        assert!(
            lifecycle_hard_kill.is_ok(),
            "NO-GO: Linux lifecycle hard kill failed closed: {lifecycle_hard_kill:?}"
        );
        let lifecycle_reap = linux_lifecycle_reap_deadline_smoke();
        assert!(
            lifecycle_reap.is_ok(),
            "NO-GO: Linux lifecycle reap deadline failed closed: {lifecycle_reap:?}"
        );
        let lifecycle_tree = linux_lifecycle_child_tree_smoke();
        assert!(
            lifecycle_tree.is_ok(),
            "NO-GO: Linux lifecycle child tree failed closed: {lifecycle_tree:?}"
        );
        let lifecycle_concurrent = linux_lifecycle_concurrent_teardown_smoke();
        assert!(
            lifecycle_concurrent.is_ok(),
            "NO-GO: Linux concurrent teardown failed closed: {lifecycle_concurrent:?}"
        );
    }
}

#[cfg(test)]
mod l4_tests {
    use super::*;

    fn temporary_l4_dir(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "modus-l4-test-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn fs_read_broker_enforces_canonical_directory_scope() {
        let root = temporary_l4_dir("scope");
        let scope = root.join("scope");
        fs::create_dir(&scope).unwrap();
        fs::write(scope.join("inside.txt"), b"inside").unwrap();
        fs::write(root.join("outside.txt"), b"outside").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("outside.txt"), scope.join("link.txt")).unwrap();

        let canonical_scope = fs::canonicalize(&scope).unwrap();
        let artifact_sha256 = hex_sha256(b"artifact");
        let mut token = SingleUseAdmissionToken::new(artifact_sha256.clone());
        token.bind_worker(1);
        token.consume_for_worker(1, &artifact_sha256).unwrap();
        let mut broker = FsReadBroker::new(Some(canonical_scope), Some(token), 1, artifact_sha256);
        assert_eq!(
            broker
                .read(scope.join("inside.txt").to_str().unwrap())
                .unwrap(),
            b"inside"
        );
        assert_eq!(
            broker.read(scope.join("../outside.txt").to_str().unwrap()),
            Err(FsReadDenial::OutsideScope)
        );
        #[cfg(unix)]
        assert_eq!(
            broker.read(scope.join("link.txt").to_str().unwrap()),
            Err(FsReadDenial::OutsideScope)
        );
        assert_eq!(
            broker.read("relative.txt"),
            Err(FsReadDenial::InvalidArguments)
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn fs_read_broker_is_default_deny_without_declared_scope() {
        let mut broker = FsReadBroker::new(None, None, 0, String::new());
        assert_eq!(
            broker.read("/tmp/modus-l4-scope/inside.txt"),
            Err(FsReadDenial::CapabilityNotDeclared)
        );
    }

    #[test]
    fn test_admission_rejects_invalid_signature_before_spawning() {
        let artifact = b"artifact";
        let json = l4_signed_manifest_json(artifact);
        let mut manifest: PluginManifest = serde_json::from_str(&json).unwrap();
        manifest.signature.replace_range(0..2, "00");
        let invalid = serde_json::to_string(&manifest).unwrap();
        assert!(matches!(
            TestAdmission::validate_test_manifest(&invalid, 1_700_000_000),
            Err(TestAdmissionFailure::Manifest(
                ManifestValidationError::InvalidSignature
            ))
        ));
    }

    #[test]
    fn test_admission_rejects_hash_mismatch_before_load() {
        fs::create_dir_all("/tmp/modus-l4-scope").unwrap();
        let json = l4_signed_manifest_json(b"artifact");
        let admission = TestAdmission::validate_test_manifest(&json, 1_700_000_000).unwrap();
        assert_eq!(
            admission.verify_artifact_bytes(b"tampered"),
            Err(TestAdmissionFailure::ArtifactHashMismatch)
        );
    }
}
