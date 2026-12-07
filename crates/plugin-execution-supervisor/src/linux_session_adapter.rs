//! Linux process-backed adapter for `execute_assessed_worker`, gated to
//! fixture manifests signed by the test key.
//!
//! The adapter spawns the bundled worker into a delegated cgroup with every
//! control in `REQUIRED_LINUX_CONTROLS` active, and only then constructs the
//! platform assessment — before any artifact byte is transferred. Artifact
//! integrity is validated against the manifest SHA-256 before the worker
//! process even exists. Production admission stays default-deny: this module
//! only accepts test-key manifests and has no production callsite; external
//! catalogs, desktop ingress, and CSP remain out of scope.

// The adapter is fixture-gated and intentionally has no production callsite
// yet; its entry points are exercised by tests/smokes only. When a production
// caller is admitted through the separate production-admission path, these
// items become live without further changes.
#![allow(dead_code)]

use modus_plugin_execution_protocol::plugin_manifest::FS_READ_CAPABILITY;
use modus_plugin_execution_protocol::{
    HostProvenance, HostTrustLevel, InvocationOutcome, MAX_IPC_FRAME_BYTES,
};

use super::{FsReadBroker, TestAdmission, TestAdmissionFailure};

/// The session Execute frame carries the artifact inline, so the artifact is
/// bounded by the IPC frame ceiling rather than the wasm module ceiling.
/// Larger production transfer would require chunked transfer and stays out of
/// scope for this fixture adapter.
const MAX_SESSION_ARTIFACT_BYTES: usize = MAX_IPC_FRAME_BYTES / 2;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum FixtureSessionError {
    /// The process environment is not the fixture smoke; the adapter refuses
    /// to run outside fixture control (default-deny).
    NotFixtureGated,
    Admission(TestAdmissionFailure),
    ArtifactExceedsSessionFrame,
    UnsupportedPlatform,
    SpawnFailed(String),
    Protocol(String),
}

/// Result of the platform-independent pre-transfer validation. No worker
/// process exists when this returns, so a rejection here is proof that no
/// artifact byte was ever transferred.
pub(crate) struct FixtureAdmissionDecision {
    pub(crate) admission: TestAdmission,
    pub(crate) provenance: HostProvenance,
    pub(crate) host_granted_capabilities: Vec<String>,
}

/// Validate the fixture manifest, artifact hash, and declared capabilities
/// before any worker process is spawned or any byte is transferred. Accepts
/// only manifests signed by the test key; production-signed or unsigned
/// manifests are rejected here, which keeps production default-deny.
pub(crate) fn validate_fixture_execution(
    manifest_json: &str,
    artifact: &[u8],
    now_epoch: u64,
    fixture_gate_open: bool,
) -> Result<FixtureAdmissionDecision, FixtureSessionError> {
    if !fixture_gate_open {
        return Err(FixtureSessionError::NotFixtureGated);
    }
    if artifact.len() > MAX_SESSION_ARTIFACT_BYTES {
        return Err(FixtureSessionError::ArtifactExceedsSessionFrame);
    }
    let admission = TestAdmission::validate_test_manifest(manifest_json, now_epoch)
        .map_err(FixtureSessionError::Admission)?;
    // SHA-256 validation against the manifest happens before any transfer:
    // a mismatch never reaches process creation.
    admission
        .verify_artifact_bytes(artifact)
        .map_err(FixtureSessionError::Admission)?;
    let provenance = HostProvenance::from_host_catalog(
        &admission.manifest.plugin_id,
        &admission.manifest.version,
        &admission.manifest.artifact_sha256,
        "fixture-catalog",
        HostTrustLevel::Verified,
        "fixture-session",
        "fixture-workspace",
        "fixture-run",
        1,
    )
    .map_err(|_| FixtureSessionError::SpawnFailed("invalid provenance".to_owned()))?;
    let host_granted_capabilities = if admission.canonical_fs_read_scope.is_some() {
        vec![FS_READ_CAPABILITY.to_owned()]
    } else {
        Vec::new()
    };
    Ok(FixtureAdmissionDecision {
        admission,
        provenance,
        host_granted_capabilities,
    })
}

/// The fixture gate is open only inside the deliberate Linux smoke/test
/// environment. Production never sets this variable; the adapter therefore
/// defaults to deny outside fixture control.
pub(crate) fn fixture_gate_open() -> bool {
    std::env::var_os("MODUS_PLUGIN_LINUX_SMOKE").is_some() || cfg!(test)
}

/// Translate one brokered fs-read into the host invocation outcome. Paths
/// outside the canonical manifest scope, undeclared capabilities, and budget
/// exhaustion are failures returned to the worker — never host panics.
pub(crate) fn broker_fs_read_outcome(
    broker: &mut FsReadBroker,
    capability: Option<&str>,
    payload: Option<&serde_json::Value>,
) -> InvocationOutcome {
    if capability != Some(FS_READ_CAPABILITY) {
        return InvocationOutcome::Failure("capability_not_declared".to_owned());
    }
    let path = payload
        .and_then(|payload| payload.get("path"))
        .and_then(serde_json::Value::as_str);
    let Some(path) = path else {
        return InvocationOutcome::Failure("invalid_arguments".to_owned());
    };
    if path.len() > 4096 {
        return InvocationOutcome::Failure("invalid_arguments".to_owned());
    }
    match broker.read(path) {
        Ok(bytes) => {
            use base64::Engine;
            let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
            InvocationOutcome::Success(serde_json::json!({ "bytes_base64": encoded }))
        }
        Err(denial) => InvocationOutcome::Failure(denial.reason().to_owned()),
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::fs::File;
    use std::io::{self, Read, Write};
    use std::os::fd::AsRawFd;
    use std::time::{Duration, Instant};

    use modus_plugin_execution_protocol::resource_policy::APPROVED_RESOURCE_POLICY;
    use modus_plugin_execution_protocol::worker_admission::{
        AssessedWorker, PlatformAssessment, WorkerTransport,
    };
    use modus_plugin_execution_protocol::{DeadlineReader, InvocationOutcome};

    use super::super::linux_cgroup::{
        self, LinuxCgroupV2, LinuxWorkerProcess, WorkerCgroupIdentity, WorkerCgroupLease,
    };
    use modus_plugin_execution_protocol::worker_admission::PluginHostcallRateLimiterRegistry;

    use super::super::{
        FsReadBroker, REQUIRED_LINUX_CONTROLS, REQUIRED_POLICY, SingleUseAdmissionToken,
        create_bootstrap_challenge, execute_assessed_worker,
    };
    use super::{
        FixtureSessionError, broker_fs_read_outcome, fixture_gate_open, validate_fixture_execution,
    };

    /// Process-backed transport for exactly one worker child. Reads and writes
    /// are poll-driven and never block past their absolute deadline;
    /// termination is a non-blocking cgroup kill plus direct SIGKILL fallback;
    /// reap is bounded by the caller's deadline.
    pub(crate) struct LinuxSessionTransport {
        child: LinuxWorkerProcess,
        cgroup: WorkerCgroupLease,
        input: File,
        output: File,
    }

    impl LinuxSessionTransport {
        fn revents(fd: i32, events: i16, deadline: Instant) -> io::Result<i16> {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "deadline elapsed"));
            }
            let millis = remaining.as_millis().min(i32::MAX as u128) as i32;
            let mut pollfd = libc::pollfd {
                fd,
                events,
                revents: 0,
            };
            loop {
                // SAFETY: see poll_fd — single valid descriptor, owned fd.
                let result = unsafe { libc::poll(&mut pollfd, 1, millis) };
                if result == 0 {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, "poll deadline"));
                }
                if result > 0 {
                    return Ok(pollfd.revents);
                }
                let error = io::Error::last_os_error();
                if error.kind() != io::ErrorKind::Interrupted {
                    return Err(error);
                }
                if Instant::now() >= deadline {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, "deadline elapsed"));
                }
            }
        }
    }

    impl DeadlineReader for LinuxSessionTransport {
        fn read_with_deadline(
            &mut self,
            buffer: &mut [u8],
            deadline: Instant,
        ) -> io::Result<usize> {
            let revents = Self::revents(self.output.as_raw_fd(), libc::POLLIN, deadline)?;
            if revents & (libc::POLLIN | libc::POLLHUP) != 0 {
                return self.output.read(buffer);
            }
            if revents & libc::POLLERR != 0 {
                return Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "worker pipe error",
                ));
            }
            Err(io::Error::new(io::ErrorKind::TimedOut, "no worker data"))
        }
    }

    // SAFETY: this transport owns the exact pipe pair and process tree of the
    // single worker spawned into its cgroup lease. poll-driven I/O honors the
    // absolute deadlines and never blocks past them; `request_termination`
    // issues only non-blocking kill syscalls covering the whole process tree
    // (cgroup.kill plus direct SIGKILL); `reap_until` returns only after the
    // child is reaped and the empty cgroup lease removed, or errors by the
    // deadline. Drop repeats the non-blocking termination so an abandoned
    // assessment cannot leave a worker running.
    unsafe impl WorkerTransport for LinuxSessionTransport {
        fn write_with_deadline(&mut self, frame: &[u8], deadline: Instant) -> io::Result<()> {
            let mut written = 0;
            while written < frame.len() {
                let revents = Self::revents(self.input.as_raw_fd(), libc::POLLOUT, deadline)?;
                if revents & libc::POLLOUT == 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::BrokenPipe,
                        "worker stdin closed",
                    ));
                }
                match self.input.write(&frame[written..]) {
                    Ok(0) => {
                        return Err(io::Error::new(
                            io::ErrorKind::WriteZero,
                            "worker stdin write zero",
                        ));
                    }
                    Ok(count) => written += count,
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => {
                        if Instant::now() >= deadline {
                            return Err(io::Error::new(
                                io::ErrorKind::TimedOut,
                                "deadline elapsed",
                            ));
                        }
                    }
                    Err(error) => return Err(error),
                }
                if Instant::now() >= deadline && written < frame.len() {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, "write deadline"));
                }
            }
            self.input.flush()
        }

        fn request_termination(&mut self) {
            let _ = self.cgroup.kill_process_tree();
            let _ = self.child.kill();
        }

        fn reap_until(&mut self, deadline: Instant) -> io::Result<()> {
            loop {
                if let Some(_status) = self.child.try_wait()? {
                    // The child is reaped; the lease is removed only when its
                    // cgroup is empty, so a stuck tree surfaces as an error
                    // instead of a silent residue.
                    self.cgroup
                        .cleanup()
                        .map_err(|_| io::Error::new(io::ErrorKind::Other, "cgroup cleanup"))?;
                    return Ok(());
                }
                if Instant::now() >= deadline {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, "reap deadline"));
                }
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    }

    impl Drop for LinuxSessionTransport {
        fn drop(&mut self) {
            let _ = self.cgroup.kill_process_tree();
            let _ = self.child.kill();
        }
    }

    fn spawn_session_worker(
        worker_path: &std::path::Path,
        provenance: &modus_plugin_execution_protocol::HostProvenance,
        challenge: &str,
    ) -> Result<LinuxSessionTransport, FixtureSessionError> {
        let manager = LinuxCgroupV2::discover()
            .map_err(|error| FixtureSessionError::SpawnFailed(format!("cgroup: {error:?}")))?;
        let identity = WorkerCgroupIdentity::from_provenance(provenance);
        let mut cgroup = manager
            .prepare_worker(identity.clone(), REQUIRED_POLICY)
            .map_err(|error| FixtureSessionError::SpawnFailed(format!("cgroup: {error:?}")))?;
        let mut child = match linux_cgroup::launch_worker_in_cgroup_for_session(
            &cgroup,
            worker_path,
            challenge,
        ) {
            Ok(child) => child,
            Err(error) => {
                let mut cgroup = cgroup;
                let _ = cgroup.cleanup();
                return Err(FixtureSessionError::SpawnFailed(format!("launch: {error}")));
            }
        };
        if let Err(error) = cgroup.verify_atomic_placement(&identity, child.id()) {
            let _ = child.kill();
            let _ = child.try_wait();
            let mut cgroup = cgroup;
            let _ = cgroup.cleanup();
            return Err(FixtureSessionError::SpawnFailed(format!(
                "placement: {error:?}"
            )));
        }
        if linux_cgroup::verify_worker_isolation_at_birth(child.id()).is_err() {
            let _ = child.kill();
            let _ = child.try_wait();
            let mut cgroup = cgroup;
            let _ = cgroup.cleanup();
            return Err(FixtureSessionError::SpawnFailed(
                "isolation verification failed".to_owned(),
            ));
        }
        let (Some(input), Some(output)) = (child.stdin(), child.stdout()) else {
            let _ = child.kill();
            let _ = child.try_wait();
            let mut cgroup = cgroup;
            let _ = cgroup.cleanup();
            return Err(FixtureSessionError::SpawnFailed("worker pipes".to_owned()));
        };
        Ok(LinuxSessionTransport {
            child,
            cgroup,
            input,
            output,
        })
    }

    /// Execute one fixture plugin through a real Linux process worker using
    /// the shared session protocol. The artifact hash is validated before the
    /// worker exists; assessment is constructed only after every required
    /// control is active on the exact spawned process; execution then flows
    /// through `execute_assessed_worker`/`WorkerSession` — never through the
    /// opcode harness.
    pub(crate) fn execute_fixture_session_linux(
        manifest_json: &str,
        artifact: &[u8],
        export: &str,
        now_epoch: u64,
        worker_path: &std::path::Path,
    ) -> Result<InvocationOutcome, FixtureSessionError> {
        let decision =
            validate_fixture_execution(manifest_json, artifact, now_epoch, fixture_gate_open())?;
        let challenge = create_bootstrap_challenge()
            .map_err(|error| FixtureSessionError::SpawnFailed(format!("challenge: {error:?}")))?;
        let transport = spawn_session_worker(worker_path, &decision.provenance, &challenge)?;
        let worker_pid = transport.child.id();

        // SAFETY: every control in REQUIRED_LINUX_CONTROLS is active on the
        // exact spawned process: cgroup placement was verified atomically and
        // namespace/seccomp/Landlock isolation at birth; the worker enforces
        // its own lockdown before the handshake; artifact bytes have not been
        // transferred — the Execute frame is the first payload the worker can
        // ever receive, and the session handshake precedes it.
        let assessment = unsafe {
            PlatformAssessment::from_adapter(
                decision.provenance.clone(),
                REQUIRED_POLICY,
                REQUIRED_LINUX_CONTROLS.iter().copied(),
            )
        };
        // SAFETY: the transport addresses the same process the assessment
        // describes, controls were verified active above, and no guest bytes
        // were transferred before this pair was assessed.
        let assessed = unsafe { AssessedWorker::from_adapter(assessment, transport) };

        let mut token =
            SingleUseAdmissionToken::new(decision.provenance.artifact_sha256().to_owned());
        token.bind_worker(worker_pid);
        token
            .consume_for_worker(worker_pid, decision.provenance.artifact_sha256())
            .map_err(FixtureSessionError::Admission)?;
        let mut broker = FsReadBroker::new(
            decision.admission.canonical_fs_read_scope.clone(),
            Some(token),
            worker_pid,
            decision.provenance.artifact_sha256().to_owned(),
        );
        let limiters = PluginHostcallRateLimiterRegistry::default();
        use base64::Engine;
        let artifact_base64 = base64::engine::general_purpose::STANDARD.encode(artifact);
        let payload = serde_json::json!({
            "artifact_base64": artifact_base64,
            "export": export,
        });
        let deadline = Instant::now()
            + Duration::from_millis(APPROVED_RESOURCE_POLICY.execution_timeout_ms.max(30_000));
        let result = execute_assessed_worker(
            assessed,
            decision.provenance,
            decision.host_granted_capabilities,
            &limiters,
            &challenge,
            modus_plugin_execution_worker_session_capability(),
            payload,
            deadline,
            |invocation| {
                broker_fs_read_outcome(&mut broker, invocation.capability(), invocation.payload())
            },
        );
        broker.mark_worker_dead();
        result.map_err(|error| FixtureSessionError::Protocol(format!("{error:?}")))
    }

    fn modus_plugin_execution_worker_session_capability() -> &'static str {
        "plugin.wasm.invoke"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modus_plugin_execution_protocol::plugin_manifest::{
        PluginCapabilityDeclaration, PluginDeclaredLimits, PluginManifest, PluginManifestPayload,
        sign_test_payload,
    };

    fn manifest_json_for(artifact_sha256: &str) -> String {
        manifest_json_with_scope(artifact_sha256, Some("/tmp"))
    }

    fn manifest_json_with_scope(artifact_sha256: &str, scope: Option<&str>) -> String {
        let payload = PluginManifestPayload {
            artifact_sha256: artifact_sha256.to_owned(),
            plugin_id: "fixture/plugin".to_owned(),
            version: "1.0.0".to_owned(),
            capabilities_declaradas: vec![PluginCapabilityDeclaration {
                capability: FS_READ_CAPABILITY.to_owned(),
                scope: scope.map(str::to_owned),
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

    fn sha256_hex(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        let digest = Sha256::digest(bytes);
        digest.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn artifact_hash_mismatch_is_rejected_before_any_transfer() {
        let artifact = b"fixture-artifact";
        let wrong = sha256_hex(b"different-artifact");
        let manifest = manifest_json_for(&wrong);
        let result = validate_fixture_execution(&manifest, artifact, 100, true);
        assert_eq!(
            result.err(),
            Some(FixtureSessionError::Admission(
                TestAdmissionFailure::ArtifactHashMismatch
            )),
            "hash mismatch must be rejected by pre-transfer validation, before any worker exists",
        );
    }

    #[test]
    fn closed_gate_denies_even_a_valid_fixture_manifest() {
        let artifact = b"fixture-artifact";
        let manifest = manifest_json_for(&sha256_hex(artifact));
        let result = validate_fixture_execution(&manifest, artifact, 100, false);
        assert_eq!(
            result.err(),
            Some(FixtureSessionError::NotFixtureGated),
            "a closed fixture gate must default-deny before any validation side effect",
        );
    }

    #[test]
    fn valid_fixture_manifest_grants_only_declared_capabilities() {
        let artifact = b"fixture-artifact";
        let manifest = manifest_json_for(&sha256_hex(artifact));
        let decision = validate_fixture_execution(&manifest, artifact, 100, true)
            .expect("valid fixture manifest must pass pre-transfer validation");
        assert_eq!(decision.host_granted_capabilities, vec![FS_READ_CAPABILITY]);
        assert_eq!(decision.provenance.artifact_sha256(), sha256_hex(artifact));
    }
}

#[cfg(all(test, target_os = "linux"))]
mod linux_real_smoke {
    use modus_plugin_execution_protocol::InvocationOutcome;
    use modus_plugin_execution_protocol::plugin_manifest::{
        FS_READ_CAPABILITY, PluginCapabilityDeclaration, PluginDeclaredLimits, PluginManifest,
        PluginManifestPayload, sign_payload_with_key, sign_test_payload,
    };
    use std::fs;

    use super::super::{TestAdmissionFailure, hex_sha256, prepare_l4_fs_scope};
    use super::linux::execute_fixture_session_linux;
    use super::{FixtureSessionError, validate_fixture_execution};

    const FS_READ_ARTIFACT: &[u8] = include_bytes!("../fixtures/fs_read.wasm");

    fn fixture_gate_ready() -> bool {
        std::env::var_os("MODUS_PLUGIN_LINUX_SMOKE").is_some()
    }

    fn stage_worker() -> std::path::PathBuf {
        let source = std::env::var("MODUS_PLUGIN_WORKER_SOURCE")
            .expect("NO-GO: session adapter smoke requires MODUS_PLUGIN_WORKER_SOURCE");
        let current = std::env::current_exe().expect("NO-GO: test executable path unavailable");
        let bundled = current
            .parent()
            .expect("NO-GO: test executable directory unavailable")
            .join("modus-plugin-worker");
        if !bundled.exists() {
            fs::copy(&source, &bundled).expect("NO-GO: unable to stage bundled worker");
        }
        bundled
    }

    fn l4_manifest(artifact: &[u8]) -> String {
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
        serde_json::to_string(&PluginManifest {
            artifact_sha256: payload.artifact_sha256.clone(),
            plugin_id: payload.plugin_id.clone(),
            version: payload.version.clone(),
            capabilities_declaradas: payload.capabilities_declaradas.clone(),
            limits: payload.limits.clone(),
            expiry_epoch: payload.expiry_epoch,
            signature,
        })
        .expect("test manifest serialization")
    }

    fn run_export(export: &str) -> Result<InvocationOutcome, FixtureSessionError> {
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
        let worker = stage_worker();
        let manifest = l4_manifest(FS_READ_ARTIFACT);
        execute_fixture_session_linux(&manifest, FS_READ_ARTIFACT, export, 100, &worker)
    }

    fn success_results(outcome: &InvocationOutcome) -> Option<Vec<i64>> {
        match outcome {
            InvocationOutcome::Success(result) => result
                .get("results")
                .and_then(serde_json::Value::as_array)
                .map(|items| items.iter().filter_map(serde_json::Value::as_i64).collect()),
            _ => None,
        }
    }

    #[test]
    fn linux_session_adapter_positive_execution_within_scope() {
        if !fixture_gate_ready() {
            return;
        }
        let outcome = run_export("read_inside").expect("NO-GO: positive execution failed");
        assert_eq!(
            success_results(&outcome),
            Some(vec![10]),
            "NO-GO: read_inside must return the scoped file length through the session protocol: {outcome:?}",
        );
        eprintln!(
            "telemetry: session-adapter case=read-inside outcome=success results=10 protocol=shared-session"
        );
    }

    #[test]
    fn linux_session_adapter_denies_dotdot_and_symlink_escapes() {
        if !fixture_gate_ready() {
            return;
        }
        let dotdot = run_export("read_dotdot_escape").expect("NO-GO: dotdot execution failed");
        assert_eq!(
            success_results(&dotdot),
            Some(vec![-2]),
            "NO-GO: dotdot escape must be denied by the broker (-2): {dotdot:?}",
        );
        eprintln!("telemetry: session-adapter case=dotdot-escape outcome=denied sentinel=-2");
        let symlink = run_export("read_symlink_escape").expect("NO-GO: symlink execution failed");
        assert_eq!(
            success_results(&symlink),
            Some(vec![-2]),
            "NO-GO: symlink escape must be denied by the broker (-2): {symlink:?}",
        );
        eprintln!("telemetry: session-adapter case=symlink-escape outcome=denied sentinel=-2");
    }

    #[test]
    fn linux_session_adapter_hash_mismatch_is_blocked_before_transfer() {
        if !fixture_gate_ready() {
            return;
        }
        let worker = stage_worker();
        let mut corrupted = FS_READ_ARTIFACT.to_vec();
        corrupted.push(0);
        // The manifest signs the corrupted bytes, but execution receives the
        // original artifact: hash mismatch must be rejected before the worker
        // process exists — pre-transfer validation ordering is structural.
        let manifest = l4_manifest(&corrupted);
        let result =
            execute_fixture_session_linux(&manifest, FS_READ_ARTIFACT, "read_inside", 100, &worker);
        assert_eq!(
            result.err(),
            Some(FixtureSessionError::Admission(
                TestAdmissionFailure::ArtifactHashMismatch
            )),
            "NO-GO: hash/provenance mismatch must be blocked before any transfer",
        );
        eprintln!("telemetry: session-adapter case=hash-mismatch blocked=pre-transfer spawn=never");
    }

    #[test]
    fn linux_session_adapter_failure_completes_and_reaps() {
        if !fixture_gate_ready() {
            return;
        }
        let outcome =
            run_export("nonexistent_export").expect("NO-GO: failure-path execution errored");
        assert!(
            matches!(outcome, InvocationOutcome::Failure(_)),
            "NO-GO: missing export must surface as execution failure, not host error: {outcome:?}",
        );
        // Reaching this assertion means the session terminated and reaped the
        // worker within the reap deadline; a stuck worker would fail the call.
        eprintln!(
            "telemetry: session-adapter case=failure outcome=execution-failure reap=complete"
        );
    }

    #[test]
    fn linux_session_adapter_rejects_non_fixture_key_before_transfer() {
        let artifact = FS_READ_ARTIFACT;
        let payload = PluginManifestPayload {
            artifact_sha256: hex_sha256(artifact),
            plugin_id: "l4-fs-read-fixture".into(),
            version: "1.0.0".into(),
            capabilities_declaradas: vec![],
            limits: PluginDeclaredLimits {
                fuel: 1_000_000,
                memory: 8 * 1024 * 1024,
            },
            expiry_epoch: 4_102_444_800,
        };
        // Signed with a non-test key: production-signed or foreign manifests
        // default-deny before any transfer.
        let signature = sign_payload_with_key(&payload, &[9u8; 32]);
        let manifest = serde_json::to_string(&PluginManifest {
            artifact_sha256: payload.artifact_sha256.clone(),
            plugin_id: payload.plugin_id.clone(),
            version: payload.version.clone(),
            capabilities_declaradas: payload.capabilities_declaradas.clone(),
            limits: payload.limits.clone(),
            expiry_epoch: payload.expiry_epoch,
            signature,
        })
        .expect("foreign manifest serialization");
        let result = validate_fixture_execution(&manifest, artifact, 100, true);
        assert!(
            matches!(result.err(), Some(FixtureSessionError::Admission(_))),
            "NO-GO: non-fixture key must default-deny",
        );
        eprintln!("telemetry: session-adapter case=foreign-key outcome=default-deny");
    }
}
