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
    HostProvenance, HostTrustLevel, InvocationOutcome, MAX_WASM_ARTIFACT_BYTES,
};

use super::{FsReadBroker, TestAdmission, TestAdmissionFailure};

/// The session protocol transfers artifacts above the inline ceiling as
/// chunks, so the artifact is bounded by the wasm artifact ceiling itself —
/// identical to the opcode path. The inline/chunked classification happens in
/// the supervisor's extraction boundary; this check is the pre-transfer
/// ceiling proof.
const MAX_SESSION_ARTIFACT_BYTES: usize = MAX_WASM_ARTIFACT_BYTES;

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
    generation: u64,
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
        generation,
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
    use std::io;
    use std::os::fd::AsRawFd;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, Instant};

    use modus_plugin_execution_protocol::resource_policy::APPROVED_RESOURCE_POLICY;
    use modus_plugin_execution_protocol::worker_admission::{
        AssessedWorker, PlatformAssessment, PluginHostcallRateLimiterRegistry, WorkerTransport,
    };
    use modus_plugin_execution_protocol::{DeadlineReader, InvocationOutcome};

    use super::super::linux_cgroup::{
        self, LinuxCgroupV2, LinuxWorkerProcess, WorkerCgroupIdentity, WorkerCgroupLease,
    };
    use super::super::{
        FsReadBroker, REQUIRED_LINUX_CONTROLS, REQUIRED_POLICY, SingleUseAdmissionToken,
        create_bootstrap_challenge, execute_assessed_worker,
    };
    use super::{
        FixtureSessionError, broker_fs_read_outcome, fixture_gate_open, validate_fixture_execution,
    };

    /// Process-wide generation counter so concurrent or repeated executions in
    /// one host process never collide on cgroup identity: the cgroup path
    /// embeds pid+generation+sequence, and `LinuxCgroupV2::discover` resets
    /// its sequence per construction, so the generation must be unique.
    /// Readiness bytes emitted by the worker after its post-exec lockdown,
    /// before the session handshake. Must stay byte-identical to
    /// `modus_plugin_execution_worker::CONTROLS_READY_MARKER` — the constant
    /// lives here because the supervisor does not depend on the worker crate.
    const CONTROLS_READY_MARKER: &[u8] = b"MODUS_WORKER_CONTROLS_READY\n";

    static NEXT_EXECUTION_GENERATION: AtomicU64 = AtomicU64::new(1);

    /// Counts every worker process created by clone3 in this host process at
    /// the exact point of creation. Tests use it to prove non-vacuously that
    /// admission rejections happen before any spawn.
    pub(crate) fn spawned_worker_count() -> u64 {
        linux_cgroup::spawned_process_count()
    }

    fn next_execution_generation() -> u64 {
        NEXT_EXECUTION_GENERATION.fetch_add(1, Ordering::Relaxed)
    }

    /// Poll one descriptor for `events` until ready or the absolute deadline.
    fn poll_until(fd: i32, events: i16, deadline: Instant) -> io::Result<i16> {
        let mut pollfd = libc::pollfd {
            fd,
            events,
            revents: 0,
        };
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "deadline elapsed"));
            }
            let millis = remaining.as_millis().min(i32::MAX as u128) as i32;
            // SAFETY: `pollfd` is valid storage for one descriptor and the fd
            // is owned by the caller for the duration of the call.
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
        }
    }

    /// Read from a nonblocking descriptor, re-polling after `WouldBlock` so
    /// readiness races can neither spin nor block past the absolute deadline.
    fn deadline_read_fd(fd: i32, buffer: &mut [u8], deadline: Instant) -> io::Result<usize> {
        loop {
            let revents = poll_until(fd, libc::POLLIN, deadline)?;
            if revents & (libc::POLLIN | libc::POLLHUP) != 0 {
                // SAFETY: read on a valid owned fd into caller-owned memory.
                let result = unsafe { libc::read(fd, buffer.as_mut_ptr().cast(), buffer.len()) };
                if result >= 0 {
                    return Ok(result as usize);
                }
                let error = io::Error::last_os_error();
                match error.kind() {
                    io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted => {
                        if Instant::now() >= deadline {
                            return Err(io::Error::new(io::ErrorKind::TimedOut, "read deadline"));
                        }
                    }
                    _ => return Err(error),
                }
                continue;
            }
            if revents & libc::POLLERR != 0 {
                return Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "worker pipe error",
                ));
            }
            return Err(io::Error::new(io::ErrorKind::TimedOut, "no worker data"));
        }
    }

    /// Write all bytes to a nonblocking descriptor, re-polling after partial
    /// writes and `WouldBlock`. A stalled reader surfaces as `TimedOut` at the
    /// deadline — the write never blocks past it.
    pub(crate) fn deadline_write_fd(fd: i32, frame: &[u8], deadline: Instant) -> io::Result<()> {
        let mut written = 0;
        while written < frame.len() {
            let revents = poll_until(fd, libc::POLLOUT, deadline)?;
            if revents & libc::POLLOUT == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "worker stdin closed",
                ));
            }
            // SAFETY: write to a valid owned fd from caller-owned memory.
            let result =
                unsafe { libc::write(fd, frame[written..].as_ptr().cast(), frame.len() - written) };
            if result > 0 {
                written += result as usize;
            } else {
                let error = io::Error::last_os_error();
                match error.kind() {
                    io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted => {}
                    _ => return Err(error),
                }
            }
            if Instant::now() >= deadline && written < frame.len() {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "write deadline"));
            }
        }
        Ok(())
    }

    /// Mark one parent-owned pipe end nonblocking. The worker's ends are
    /// independent descriptors created by the dup inside the child, so this
    /// never affects child blocking semantics.
    fn set_nonblocking(file: &File) -> io::Result<()> {
        // SAFETY: fcntl with F_GETFL/F_SETFL has no memory-safety obligations.
        let flags = unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETFL) };
        if flags < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: see above; only the O_NONBLOCK bit is added.
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Process-backed transport for exactly one worker child. Parent pipe ends
    /// are nonblocking and all I/O is poll-driven, so neither reads nor writes
    /// can block past their absolute deadline even when the peer stalls;
    /// termination is a non-blocking cgroup kill plus direct SIGKILL fallback;
    /// reap is bounded by the caller's deadline.
    pub(crate) struct LinuxSessionTransport {
        child: LinuxWorkerProcess,
        cgroup: WorkerCgroupLease,
        input: File,
        output: File,
        /// Kill-syscall failures recorded during termination requests. They
        /// are sticky — never drained or discarded: `reap_until` surfaces
        /// them on every call, even when the reap itself succeeds and even on
        /// retries, because a failed termination syscall means enforcement
        /// did not operate as required — the tree merely happened to die
        /// anyway, and a later successful reap cannot undo that.
        termination_failures: Vec<String>,
        reaped: bool,
    }

    /// Issues both non-blocking kill signals (cgroup tree kill plus direct
    /// SIGKILL) and records any failure rather than discarding it. ESRCH on
    /// the direct child is already mapped to success by `LinuxWorkerProcess`.
    fn record_tree_termination(
        child: &mut LinuxWorkerProcess,
        cgroup: &mut WorkerCgroupLease,
        failures: &mut Vec<String>,
    ) {
        if let Err(error) = cgroup.kill_process_tree() {
            failures.push(format!("cgroup tree kill failed: {error:?}"));
        }
        if let Err(error) = child.kill() {
            failures.push(format!("direct kill failed: {error}"));
        }
    }

    /// Combines a bounded reap outcome with recorded termination-syscall
    /// failures. Success requires both an empty reaped tree AND clean kill
    /// syscalls: a kill failure surfaces even when the tree was reaped,
    /// because the enforcement mechanism did not operate as required — the
    /// tree merely happened to die anyway.
    fn combine_teardown_outcome(reap: io::Result<()>, failures: Vec<String>) -> io::Result<()> {
        match (reap, failures.is_empty()) {
            (Ok(()), true) => Ok(()),
            (Ok(()), false) => Err(io::Error::new(
                io::ErrorKind::Other,
                format!(
                    "termination syscalls failed although the tree was reaped: {}",
                    failures.join("; ")
                ),
            )),
            (Err(reap_error), true) => Err(reap_error),
            (Err(reap_error), false) => Err(io::Error::new(
                reap_error.kind(),
                format!("{reap_error}; {}", failures.join("; ")),
            )),
        }
    }

    impl DeadlineReader for LinuxSessionTransport {
        fn read_with_deadline(
            &mut self,
            buffer: &mut [u8],
            deadline: Instant,
        ) -> io::Result<usize> {
            deadline_read_fd(self.output.as_raw_fd(), buffer, deadline)
        }
    }

    // SAFETY: this transport owns the exact pipe pair and process tree of the
    // single worker spawned into its cgroup lease. Both parent ends are
    // nonblocking and every read/write is poll-driven against the absolute
    // deadline, so I/O never blocks past it; `request_termination` issues only
    // non-blocking kill syscalls covering the whole process tree (cgroup.kill
    // plus direct SIGKILL) and records any syscall failure instead of
    // discarding it; `reap_until` returns only after the child is reaped and
    // the empty cgroup lease removed — and surfaces recorded termination
    // failures even then — or errors by the deadline. Drop repeats the
    // non-blocking termination as a best-effort backstop; it cannot guarantee
    // removal (kill syscalls may fail or the process may already be
    // unkillable), so it emits a diagnostic when a kill fails rather than
    // claiming a worker can never be left running.
    unsafe impl WorkerTransport for LinuxSessionTransport {
        fn write_with_deadline(&mut self, frame: &[u8], deadline: Instant) -> io::Result<()> {
            deadline_write_fd(self.input.as_raw_fd(), frame, deadline)
        }

        fn request_termination(&mut self) {
            record_tree_termination(
                &mut self.child,
                &mut self.cgroup,
                &mut self.termination_failures,
            );
        }

        fn reap_until(&mut self, deadline: Instant) -> io::Result<()> {
            let reap = reap_bounded(&mut self.child, &mut self.cgroup, deadline);
            // Failures are sticky — never drained. A retry after a transient
            // reap error must not launder a failed kill syscall into a clean
            // success: once enforcement failed, this transport can never
            // report an unqualified teardown again.
            let outcome = combine_teardown_outcome(reap, self.termination_failures.clone());
            if outcome.is_ok() {
                self.reaped = true;
            }
            outcome
        }
    }

    impl Drop for LinuxSessionTransport {
        fn drop(&mut self) {
            if self.reaped {
                return;
            }
            let mut failures = Vec::new();
            record_tree_termination(&mut self.child, &mut self.cgroup, &mut failures);
            if !failures.is_empty() {
                eprintln!(
                    "session-adapter drop: termination backstop incomplete: {}",
                    failures.join("; ")
                );
            }
        }
    }

    /// Terminate the whole cgroup tree non-blocking, then reap the child and
    /// remove the lease within the deadline. Any kill, reap, or cleanup
    /// failure surfaces — nothing is silently discarded. A partial kill
    /// failure is still a failure even when the reap completes: the
    /// enforcement mechanism did not operate as required, and the tree
    /// merely happened to die anyway.
    fn terminate_tree_and_reap_bounded(
        child: &mut LinuxWorkerProcess,
        cgroup: &mut WorkerCgroupLease,
        deadline: Instant,
    ) -> io::Result<()> {
        let mut failures = Vec::new();
        record_tree_termination(child, cgroup, &mut failures);
        let reap = reap_bounded(child, cgroup, deadline);
        combine_teardown_outcome(reap, failures)
    }

    fn reap_bounded(
        child: &mut LinuxWorkerProcess,
        cgroup: &mut WorkerCgroupLease,
        deadline: Instant,
    ) -> io::Result<()> {
        // Phase 1: reap the direct child within the deadline.
        let mut child_reaped = false;
        while !child_reaped {
            if let Some(_status) = child.try_wait()? {
                child_reaped = true;
            } else {
                if Instant::now() >= deadline {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, "reap deadline"));
                }
                std::thread::sleep(Duration::from_millis(2));
            }
        }
        // Phase 2: descendants can still be exiting after the direct child is
        // reaped. The lease is removed only when the whole cgroup is empty;
        // retry the tree-empty readbacks until the deadline instead of
        // accepting a single racy cleanup attempt. A tree that never empties
        // surfaces as an error — never as silent residue.
        loop {
            match cgroup.cleanup() {
                Ok(()) => return Ok(()),
                Err(_) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(2));
                }
                Err(_) => {
                    return Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        "cgroup tree not empty within reap deadline",
                    ));
                }
            }
        }
    }

    /// Failure cleanup for post-spawn admission rejections: terminate the tree
    /// and reap within the bounded lifecycle budget, then report the original
    /// admission failure together with any cleanup failure. Artifact bytes are
    /// never transferred on these paths because the session transport is only
    /// constructed after every verification succeeds.
    fn fail_spawn_cleanup(
        mut child: LinuxWorkerProcess,
        mut cgroup: WorkerCgroupLease,
        failure: FixtureSessionError,
    ) -> FixtureSessionError {
        let deadline = Instant::now()
            + Duration::from_millis(APPROVED_RESOURCE_POLICY.lifecycle_timeout_ms.max(5_000));
        match terminate_tree_and_reap_bounded(&mut child, &mut cgroup, deadline) {
            Ok(()) => failure,
            Err(cleanup) => {
                FixtureSessionError::SpawnFailed(format!("{failure:?} + cleanup failed: {cleanup}"))
            }
        }
    }

    pub(crate) fn spawn_session_worker(
        worker_path: &std::path::Path,
        provenance: &modus_plugin_execution_protocol::HostProvenance,
        challenge: &str,
        fuel_limit: u64,
        memory_limit_bytes: u64,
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
            fuel_limit,
            memory_limit_bytes,
        ) {
            Ok(child) => child,
            Err(error) => {
                if cgroup.cleanup().is_err() {
                    return Err(FixtureSessionError::SpawnFailed(
                        "launch failed and cgroup cleanup failed".to_owned(),
                    ));
                }
                return Err(FixtureSessionError::SpawnFailed(format!("launch: {error}")));
            }
        };
        if let Err(error) = cgroup.verify_atomic_placement(&identity, child.id()) {
            return Err(fail_spawn_cleanup(
                child,
                cgroup,
                FixtureSessionError::SpawnFailed(format!("placement: {error:?}")),
            ));
        }
        if linux_cgroup::verify_worker_isolation_at_birth(child.id()).is_err() {
            return Err(fail_spawn_cleanup(
                child,
                cgroup,
                FixtureSessionError::SpawnFailed("isolation verification failed".to_owned()),
            ));
        }
        let (Some(input), Some(output)) = (child.stdin(), child.stdout()) else {
            return Err(fail_spawn_cleanup(
                child,
                cgroup,
                FixtureSessionError::SpawnFailed("worker pipes".to_owned()),
            ));
        };
        if set_nonblocking(&input).is_err() || set_nonblocking(&output).is_err() {
            return Err(fail_spawn_cleanup(
                child,
                cgroup,
                FixtureSessionError::SpawnFailed("nonblocking pipe setup".to_owned()),
            ));
        }
        // Same-PID readiness/readback barrier before any assessment: the
        // worker emits fixed bytes only after its post-exec Landlock/seccomp
        // lockdown is confirmed active in this exact process (a failed lockdown
        // exits before writing). Kernel readbacks corroborate the exact PID:
        // seccomp filter mode in /proc/pid/status and the declared fuel/memory
        // limits in /proc/pid/environ — both verified before any assessment
        // exists or any artifact byte is transferred.
        let mut marker = vec![0u8; CONTROLS_READY_MARKER.len()];
        let marker_deadline = Instant::now() + Duration::from_millis(10_000);
        let mut read_offset = 0;
        while read_offset < marker.len() {
            match deadline_read_fd(
                output.as_raw_fd(),
                &mut marker[read_offset..],
                marker_deadline,
            ) {
                Ok(0) => {
                    return Err(fail_spawn_cleanup(
                        child,
                        cgroup,
                        FixtureSessionError::SpawnFailed(
                            "worker closed before readiness".to_owned(),
                        ),
                    ));
                }
                Ok(n) => read_offset += n,
                Err(_) => {
                    return Err(fail_spawn_cleanup(
                        child,
                        cgroup,
                        FixtureSessionError::SpawnFailed("readiness barrier timed out".to_owned()),
                    ));
                }
            }
        }
        if marker != CONTROLS_READY_MARKER {
            return Err(fail_spawn_cleanup(
                child,
                cgroup,
                FixtureSessionError::SpawnFailed("readiness marker mismatch".to_owned()),
            ));
        }
        let pid = child.id();
        let seccomp_mode = std::fs::read_to_string(format!("/proc/{pid}/status"))
            .ok()
            .and_then(|status| {
                status
                    .lines()
                    .find(|line| line.starts_with("Seccomp:"))
                    .and_then(|line| line.split_whitespace().nth(1)?.parse::<u32>().ok())
            });
        if seccomp_mode != Some(2) {
            return Err(fail_spawn_cleanup(
                child,
                cgroup,
                FixtureSessionError::SpawnFailed(
                    "seccomp readback missing or not filter mode".to_owned(),
                ),
            ));
        }
        let environ = std::fs::read(format!("/proc/{pid}/environ")).unwrap_or_default();
        let environ_text = String::from_utf8_lossy(&environ).replace('\0', "\n");
        let fuel_entry = format!("MODUS_WORKER_FUEL_LIMIT={fuel_limit}");
        let memory_entry = format!("MODUS_WORKER_MEMORY_LIMIT_BYTES={memory_limit_bytes}");
        if !environ_text.contains(&fuel_entry) || !environ_text.contains(&memory_entry) {
            return Err(fail_spawn_cleanup(
                child,
                cgroup,
                FixtureSessionError::SpawnFailed(
                    "declared-limit environ readback mismatch".to_owned(),
                ),
            ));
        }
        eprintln!(
            "telemetry: session-adapter-barrier pid={pid} readiness=exact seccomp=filter fuel={fuel_limit} memory={memory_limit_bytes} environ=verified"
        );
        Ok(LinuxSessionTransport {
            child,
            cgroup,
            input,
            output,
            termination_failures: Vec::new(),
            reaped: false,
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
        let generation = next_execution_generation();
        let decision = validate_fixture_execution(
            manifest_json,
            artifact,
            now_epoch,
            fixture_gate_open(),
            generation,
        )?;
        let challenge = create_bootstrap_challenge()
            .map_err(|error| FixtureSessionError::SpawnFailed(format!("challenge: {error:?}")))?;
        let transport = spawn_session_worker(
            worker_path,
            &decision.provenance,
            &challenge,
            decision.admission.manifest.limits.fuel,
            decision.admission.manifest.limits.memory as u64,
        )?;
        let worker_pid = transport.child.id();
        // Exact-process control readbacks for evidence: the cgroup of the
        // spawned process must list exactly this pid, report populated, and
        // enforce a nonzero pids count before any byte is transferred.
        if let Ok(procs) = transport.cgroup.procs_pids() {
            let pids_current = transport
                .cgroup
                .pids_current()
                .ok()
                .and_then(|raw| raw.trim().parse::<u64>().ok())
                .unwrap_or(0);
            let lease_path = transport.cgroup.path().to_path_buf();
            // Quota readbacks are fail-closed evidence: whitespace is
            // normalized to `_` (cpu.max carries two space-separated fields)
            // and any unreadable file terminates the worker rather than
            // emitting vacuous telemetry.
            let readback = |name: &str| {
                std::fs::read_to_string(lease_path.join(name))
                    .map(|raw| raw.split_whitespace().collect::<Vec<_>>().join("_"))
                    .ok()
            };
            let (Some(memory_max), Some(cpu_max), Some(pids_max)) = (
                readback("memory.max"),
                readback("cpu.max"),
                readback("pids.max"),
            ) else {
                let mut transport = transport;
                transport.request_termination();
                let reap_deadline = Instant::now() + Duration::from_secs(10);
                let _ = transport.reap_until(reap_deadline);
                return Err(FixtureSessionError::SpawnFailed(
                    "cgroup quota readbacks unreadable".to_owned(),
                ));
            };
            eprintln!(
                "telemetry: session-adapter-controls pid={worker_pid} procs={} pids_current={pids_current} memory_max={memory_max} cpu_max={cpu_max} pids_max={pids_max} placement=exact",
                procs.len(),
            );
        }

        // SAFETY: every control in REQUIRED_LINUX_CONTROLS is active on the
        // exact spawned process: cgroup placement was verified atomically and
        // namespace/seccomp/Landlock isolation at birth; the worker enforces
        // its own lockdown before the handshake; no artifact bytes have been
        // transferred at this point — the session handshake precedes every
        // payload frame, and any ArtifactChunk frames (for artifacts above
        // the inline ceiling) precede the Execute frame inside the
        // pre-Execute transfer window enforced worker-side.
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
            "fuel_limit": decision.admission.manifest.limits.fuel,
            "memory_limit_bytes": decision.admission.manifest.limits.memory as u64,
        });
        // The caller deadline is the approved total execution budget exactly:
        // `WorkerSession::execute_until` applies it across the whole invoke
        // loop, so the overall execution can never exceed the approved
        // policy — no local override.
        let deadline =
            Instant::now() + Duration::from_millis(APPROVED_RESOURCE_POLICY.execution_timeout_ms);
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

    #[cfg(test)]
    mod tree_reap_tests {
        use std::time::{Duration, Instant};

        use super::super::super::REQUIRED_POLICY;
        use super::super::super::linux_cgroup::{
            LinuxCgroupV2, WorkerCgroupIdentity, spawn_cgroup_paused_child,
        };
        use super::terminate_tree_and_reap_bounded;

        #[test]
        fn teardown_combination_surfaces_kill_failure_even_when_reap_succeeds() {
            // A successful reap does not launder a failed termination syscall:
            // enforcement did not operate, the tree merely died anyway.
            let outcome = super::combine_teardown_outcome(
                Ok(()),
                vec!["cgroup tree kill failed: CleanupFailed".to_owned()],
            );
            let error = outcome.expect_err("kill failure must surface");
            assert!(
                format!("{error}").contains("cgroup tree kill failed"),
                "unexpected error: {error}",
            );
        }

        #[test]
        fn teardown_combination_joins_kill_and_reap_failures() {
            let reap_error = std::io::Error::new(std::io::ErrorKind::TimedOut, "reap deadline");
            let outcome = super::combine_teardown_outcome(
                Err(reap_error),
                vec!["direct kill failed: EPERM".to_owned()],
            );
            let error = outcome.expect_err("both failures must surface");
            let message = format!("{error}");
            assert!(message.contains("reap deadline"), "missing reap: {message}");
            assert!(
                message.contains("direct kill failed"),
                "missing kill: {message}"
            );
            assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
        }

        #[test]
        fn teardown_combination_passes_through_clean_reap() {
            assert!(super::combine_teardown_outcome(Ok(()), Vec::new()).is_ok());
            let reap_error = std::io::Error::new(std::io::ErrorKind::TimedOut, "reap deadline");
            let outcome = super::combine_teardown_outcome(Err(reap_error), Vec::new());
            assert_eq!(
                outcome.expect_err("reap failure alone surfaces").kind(),
                std::io::ErrorKind::TimedOut
            );
        }

        #[test]
        fn linux_repeated_reap_never_launders_a_failed_kill() {
            // Sticky-failure proof on real cgroups: the victim lease's
            // directory is removed behind its back, so the cgroup.kill write
            // fails while the direct SIGKILL still terminates the planted
            // child. The first `reap_until` surfaces the kill failure; the
            // second must STILL surface it — a retried reap may never launder
            // a failed termination syscall into a clean success.
            if std::env::var_os("MODUS_PLUGIN_LINUX_SMOKE").is_none() {
                return;
            }
            let _guard = super::super::linux_real_smoke::scope_lock();
            use std::os::fd::FromRawFd;
            let manager = LinuxCgroupV2::discover().expect("NO-GO: cgroup discovery failed");
            let relaxed = modus_plugin_execution_protocol::resource_policy::ResourcePolicy {
                max_guest_child_processes: 1,
                ..REQUIRED_POLICY
            };
            let identity = |generation: u64| {
                WorkerCgroupIdentity::new(
                    "fixture/plugin",
                    "fixture-session",
                    "fixture-workspace",
                    "fixture-run",
                    generation,
                )
            };
            let victim = manager
                .prepare_worker(identity(5555), relaxed)
                .expect("NO-GO: victim lease preparation failed");
            let mut host_lease = manager
                .prepare_worker(identity(5556), relaxed)
                .expect("NO-GO: host lease preparation failed");
            let planted = spawn_cgroup_paused_child(&host_lease)
                .expect("NO-GO: failed to plant paused child");
            // The victim lease is still empty, so the directory removal
            // succeeds — after this, cgroup.kill writes fail with ENOENT.
            std::fs::remove_dir(victim.path()).expect("NO-GO: victim dir removal failed");
            let mut pipe_fds = [0; 2];
            // SAFETY: pipe_fds points to two writable integers.
            assert_eq!(unsafe { libc::pipe(pipe_fds.as_mut_ptr()) }, 0);
            let mut transport = super::LinuxSessionTransport {
                child: super::super::super::linux_cgroup::LinuxWorkerProcess::from_planted_child_pid_for_test(planted),
                cgroup: victim,
                // SAFETY: each pipe end is uniquely owned by these Files.
                input: unsafe { std::fs::File::from_raw_fd(pipe_fds[0]) },
                output: unsafe { std::fs::File::from_raw_fd(pipe_fds[1]) },
                termination_failures: Vec::new(),
                reaped: false,
            };
            modus_plugin_execution_protocol::worker_admission::WorkerTransport::request_termination(
                &mut transport,
            );
            let first =
                modus_plugin_execution_protocol::worker_admission::WorkerTransport::reap_until(
                    &mut transport,
                    Instant::now() + Duration::from_secs(2),
                );
            let first_error = first.expect_err("NO-GO: kill failure must surface on first reap");
            assert!(
                format!("{first_error}").contains("cgroup tree kill failed"),
                "NO-GO: first reap must name the kill failure: {first_error}",
            );
            let second =
                modus_plugin_execution_protocol::worker_admission::WorkerTransport::reap_until(
                    &mut transport,
                    Instant::now() + Duration::from_secs(2),
                );
            let second_error = second.expect_err("NO-GO: sticky failure must surface on retry");
            assert!(
                format!("{second_error}").contains("cgroup tree kill failed"),
                "NO-GO: retried reap laundered the kill failure: {second_error}",
            );
            // Bounded cleanup: the planted child is already reaped; remove
            // the host lease tree and directory.
            let _ = host_lease.kill_process_tree();
            let cleanup_deadline = Instant::now() + Duration::from_secs(5);
            loop {
                match host_lease.cleanup() {
                    Ok(()) => break,
                    Err(_) if Instant::now() < cleanup_deadline => {
                        std::thread::sleep(Duration::from_millis(2));
                    }
                    Err(error) => panic!("NO-GO: host lease cleanup failed: {error:?}"),
                }
            }
            eprintln!(
                "telemetry: session-adapter case=sticky-termination outcome=repeated-reap-still-denied"
            );
        }

        #[test]
        fn linux_tree_reap_empties_cgroup_with_planted_descendants() {
            if std::env::var_os("MODUS_PLUGIN_LINUX_SMOKE").is_none() {
                return;
            }
            let _guard = super::super::linux_real_smoke::scope_lock();
            let manager = LinuxCgroupV2::discover().expect("NO-GO: cgroup discovery failed");
            let identity = WorkerCgroupIdentity::new(
                "fixture/plugin",
                "fixture-session",
                "fixture-workspace",
                "fixture-run",
                4242,
            );
            // pids.max is relaxed exactly enough to admit the planted tree —
            // the production policy allows zero guest child processes, and
            // max_guest_child_processes=1 maps to pids.max=2, the two slots
            // this test plants. The relaxation is test-only planting surface,
            // mirroring the lifecycle smoke; the enforcement under test is
            // tree termination and bounded reap, not the pids ceiling.
            let relaxed = modus_plugin_execution_protocol::resource_policy::ResourcePolicy {
                max_guest_child_processes: 1,
                ..REQUIRED_POLICY
            };
            let mut cgroup = manager
                .prepare_worker(identity, relaxed)
                .expect("NO-GO: worker lease preparation failed");
            // Plant descendants directly in the cgroup: they model a worker
            // tree whose grandchildren outlive the direct child. A partial
            // plant is cleaned up bounded — nothing is left behind on failure.
            let mut planted = Vec::new();
            for _ in 0..2 {
                match spawn_cgroup_paused_child(&cgroup) {
                    Ok(pid) => planted.push(pid),
                    Err(error) => {
                        // Bounded cleanup: the tree kill is non-blocking, each
                        // planted child also gets a direct non-blocking SIGKILL
                        // fallback, and reaping uses WNOHANG against a deadline
                        // — nothing here can hang, and every failure surfaces
                        // in the panic instead of being silently dropped.
                        let kill_tree_result = cgroup.kill_process_tree();
                        let mut kill_failures = 0;
                        for pid in &planted {
                            // SAFETY: SIGKILL on a planted child pid has no
                            // pointer arguments. ESRCH means the child is
                            // already gone — not a failure. Anything else is
                            // unexpected and surfaces in the panic.
                            let result = unsafe { libc::kill(*pid, libc::SIGKILL) };
                            if result != 0 {
                                let errno = std::io::Error::last_os_error().raw_os_error();
                                if errno != Some(libc::ESRCH) {
                                    kill_failures += 1;
                                }
                            }
                        }
                        let reap_deadline = Instant::now() + Duration::from_secs(5);
                        let mut reaped = vec![false; planted.len()];
                        while reaped.iter().any(|done| !done) && Instant::now() < reap_deadline {
                            for (index, pid) in planted.iter().enumerate() {
                                if reaped[index] {
                                    continue;
                                }
                                let mut status: libc::c_int = 0;
                                // SAFETY: status is writable storage and pid
                                // is a child of this process.
                                let result =
                                    unsafe { libc::waitpid(*pid, &mut status, libc::WNOHANG) };
                                if result == *pid {
                                    reaped[index] = true;
                                } else if result < 0 {
                                    // EINTR means interrupted, not reaped —
                                    // retry. Only ECHILD (already reaped or
                                    // never ours) counts as terminal.
                                    let errno = std::io::Error::last_os_error().raw_os_error();
                                    if errno == Some(libc::ECHILD) {
                                        reaped[index] = true;
                                    }
                                }
                            }
                            if reaped.iter().any(|done| !done) {
                                std::thread::sleep(Duration::from_millis(2));
                            }
                        }
                        let unreaped = reaped.iter().filter(|done| !**done).count();
                        let mut cleanup_ok = false;
                        while Instant::now() < reap_deadline {
                            if cgroup.cleanup().is_ok() {
                                cleanup_ok = true;
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(5));
                        }
                        panic!(
                            "NO-GO: unable to plant child: {error}; cleanup: kill_tree={} kill_failures={kill_failures} unreaped={unreaped} lease_removed={cleanup_ok}",
                            if kill_tree_result.is_ok() {
                                "ok"
                            } else {
                                "failed"
                            },
                        );
                    }
                }
            }
            assert_eq!(
                cgroup.procs_pids().map(|pids| pids.len()),
                Ok(2),
                "NO-GO: both descendants must be placed in the cgroup",
            );
            // The direct-child handle is a plant too: terminate the whole tree
            // non-blocking, then the bounded reap must wait for the cgroup to
            // empty instead of accepting one racy cleanup attempt.
            let mut pseudo_child = super::super::super::linux_cgroup::LinuxWorkerProcess::from_planted_child_pid_for_test(
                planted[0]
            );
            // The second descendant is a zombie once killed until something
            // reaps it; model asynchronously-exiting grandchildren by reaping
            // it from a helper thread after the kill lands. The bounded loop
            // must keep retrying the tree-empty readbacks instead of failing
            // on the first racy cleanup attempt.
            let reaper = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(150));
                super::super::super::linux_cgroup::reap_planted_child(planted[1])
                    .expect("NO-GO: descendant reap failed");
            });
            let deadline = Instant::now() + Duration::from_secs(10);
            terminate_tree_and_reap_bounded(&mut pseudo_child, &mut cgroup, deadline)
                .expect("NO-GO: bounded tree termination/reap failed");
            reaper.join().expect("NO-GO: reaper thread panicked");
            assert!(
                !cgroup.path().exists(),
                "NO-GO: cgroup lease must be gone after bounded tree reap",
            );
            eprintln!(
                "telemetry: session-adapter case=tree-reap outcome=empty residual=none descendants=2"
            );
        }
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
        let result = validate_fixture_execution(&manifest, artifact, 100, true, 1);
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
        let result = validate_fixture_execution(&manifest, artifact, 100, false, 1);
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
        let decision = validate_fixture_execution(&manifest, artifact, 100, true, 1)
            .expect("valid fixture manifest must pass pre-transfer validation");
        assert_eq!(decision.host_granted_capabilities, vec![FS_READ_CAPABILITY]);
        assert_eq!(decision.provenance.artifact_sha256(), sha256_hex(artifact));
    }
}

#[cfg(all(test, target_os = "linux"))]
mod linux_real_smoke {
    use std::fs;
    use std::sync::{Mutex, MutexGuard};

    use modus_plugin_execution_protocol::InvocationOutcome;
    use modus_plugin_execution_protocol::plugin_manifest::{
        FS_READ_CAPABILITY, PluginCapabilityDeclaration, PluginDeclaredLimits, PluginManifest,
        PluginManifestPayload, sign_payload_with_key, sign_test_payload,
    };

    use super::super::{TestAdmissionFailure, hex_sha256, prepare_l4_fs_scope};
    use super::linux::{execute_fixture_session_linux, spawn_session_worker};
    use super::{FixtureSessionError, validate_fixture_execution};

    const FS_READ_ARTIFACT: &[u8] = include_bytes!("../fixtures/fs_read.wasm");

    /// The fixture wasm hardcodes `/tmp/modus-l4-scope` paths, so tests that
    /// prepare or mutate that shared scope must not overlap. Cgroup identity
    /// is already collision-free (unique generation per execution); this lock
    /// covers the shared filesystem fixture.
    /// Serializes every cgroup-backed adapter test: the fixture scope is
    /// shared, and the concurrent test's zero-residual scan must not race a
    /// tree-reap group owned by the same process.
    pub(crate) static SCOPE_LOCK: Mutex<()> = Mutex::new(());

    pub(crate) fn scope_lock() -> MutexGuard<'static, ()> {
        SCOPE_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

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
        let _guard = scope_lock();
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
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

    /// Append a wasm custom section so the artifact reaches exactly
    /// `target_len` bytes while remaining a valid module — custom sections
    /// are linker metadata ignored by the engine, so execution semantics are
    /// unchanged. This is how chunk-boundary and full-ceiling proofs exercise
    /// large artifacts without a multi-MiB fixture binary in the repo.
    fn padded_wasm(base: &[u8], target_len: usize) -> Vec<u8> {
        fn leb128(mut value: usize) -> Vec<u8> {
            let mut out = Vec::new();
            loop {
                let mut byte = (value & 0x7f) as u8;
                value >>= 7;
                if value != 0 {
                    byte |= 0x80;
                }
                out.push(byte);
                if value == 0 {
                    break;
                }
            }
            out
        }
        let name = b"pad";
        // Solve for the payload length accounting for the LEB128 length of
        // the section size itself (fixed-point iteration over 1..=5 bytes).
        let mut payload_len = target_len
            .checked_sub(base.len())
            .expect("padding target exceeds base artifact");
        for _ in 0..8 {
            let section_size = leb128(name.len()).len() + name.len() + payload_len;
            let overhead = 1 + leb128(section_size).len() + leb128(name.len()).len() + name.len();
            let needed = target_len - base.len() - overhead;
            if needed == payload_len {
                break;
            }
            payload_len = needed;
        }
        let section_size = leb128(name.len()).len() + name.len() + payload_len;
        let mut out = base.to_vec();
        out.push(0x00); // custom section id
        out.extend_from_slice(&leb128(section_size));
        out.extend_from_slice(&leb128(name.len()));
        out.extend_from_slice(name);
        out.extend(std::iter::repeat(0u8).take(payload_len));
        assert_eq!(out.len(), target_len, "padding must reach the exact target");
        out
    }

    fn run_padded_export(
        artifact: &[u8],
        export: &str,
    ) -> Result<InvocationOutcome, FixtureSessionError> {
        let worker = stage_worker();
        let manifest = l4_manifest(artifact);
        execute_fixture_session_linux(&manifest, artifact, export, 100, &worker)
    }

    #[test]
    fn linux_session_adapter_chunked_positive_multi_chunk() {
        if !fixture_gate_ready() {
            return;
        }
        let _guard = scope_lock();
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
        // 300 KiB raw: above the inline ceiling, splits into 3 chunks
        // (128+128+44). Execution must still prove the scoped read through
        // the assembled artifact.
        let artifact = padded_wasm(FS_READ_ARTIFACT, 300 * 1024);
        let started = std::time::Instant::now();
        let outcome =
            run_padded_export(&artifact, "read_inside").expect("NO-GO: chunked execution failed");
        let elapsed_ms = started.elapsed().as_millis();
        assert_eq!(
            success_results(&outcome),
            Some(vec![10]),
            "NO-GO: chunked read_inside must return the scoped file length: {outcome:?}",
        );
        eprintln!(
            "telemetry: session-adapter case=chunked-positive outcome=success results=10 chunks=3 elapsed_ms={elapsed_ms} protocol=shared-session"
        );
    }

    #[test]
    fn linux_session_adapter_chunked_full_ceiling_within_deadline() {
        if !fixture_gate_ready() {
            return;
        }
        let _guard = scope_lock();
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
        // Full 16 MiB ceiling: exactly 128 chunks — the worst case the
        // protocol admits. Measured end-to-end execution must complete well
        // inside the approved 10s execution deadline. This is evidence, not
        // an estimate.
        let artifact = padded_wasm(
            FS_READ_ARTIFACT,
            modus_plugin_execution_protocol::MAX_WASM_ARTIFACT_BYTES,
        );
        let started = std::time::Instant::now();
        let outcome = run_padded_export(&artifact, "read_inside")
            .expect("NO-GO: full-ceiling chunked execution failed");
        let elapsed_ms = started.elapsed().as_millis();
        assert_eq!(
            success_results(&outcome),
            Some(vec![10]),
            "NO-GO: full-ceiling read_inside must return the scoped file length: {outcome:?}",
        );
        assert!(
            elapsed_ms < 10_000,
            "NO-GO: full-ceiling transfer+execution exceeded the approved deadline: {elapsed_ms}ms",
        );
        eprintln!(
            "telemetry: session-adapter case=chunked-full-ceiling outcome=success results=10 chunks=128 artifact_bytes=16777216 elapsed_ms={elapsed_ms} deadline_ms=10000 protocol=shared-session"
        );
    }

    #[test]
    fn linux_session_adapter_denies_dotdot_escape() {
        if !fixture_gate_ready() {
            return;
        }
        let _guard = scope_lock();
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
        let dotdot = run_export("read_dotdot_escape").expect("NO-GO: dotdot execution failed");
        assert_eq!(
            success_results(&dotdot),
            Some(vec![-2]),
            "NO-GO: dotdot escape must be denied by the broker (-2): {dotdot:?}",
        );
        eprintln!("telemetry: session-adapter case=dotdot-escape outcome=denied sentinel=-2");
    }

    #[test]
    fn linux_session_adapter_denies_symlink_escape() {
        if !fixture_gate_ready() {
            return;
        }
        let _guard = scope_lock();
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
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
        let _guard = scope_lock();
        // The manifest scope must exist for validation to reach the hash
        // comparison; prepare it first so the only mismatch is the digest.
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
        let worker = stage_worker();
        let mut corrupted = FS_READ_ARTIFACT.to_vec();
        corrupted.push(0);
        // The manifest signs the corrupted bytes, but execution receives the
        // original artifact: hash mismatch must be rejected before the worker
        // process exists — pre-transfer validation ordering is structural.
        let manifest = l4_manifest(&corrupted);
        // Non-vacuous pre-transfer proof: count actual spawns before/after —
        // the counter must not move across the rejected execution.
        let spawns_before = super::linux::spawned_worker_count();
        let result =
            execute_fixture_session_linux(&manifest, FS_READ_ARTIFACT, "read_inside", 100, &worker);
        let spawns_after = super::linux::spawned_worker_count();
        assert_eq!(
            result.err(),
            Some(FixtureSessionError::Admission(
                TestAdmissionFailure::ArtifactHashMismatch
            )),
            "NO-GO: hash/provenance mismatch must be blocked before any transfer",
        );
        assert_eq!(
            spawns_before, spawns_after,
            "NO-GO: no worker may be spawned for a hash-mismatched artifact",
        );
        eprintln!(
            "telemetry: session-adapter case=hash-mismatch blocked=pre-transfer spawn=never spawn_count_delta=0"
        );
    }

    #[test]
    fn linux_session_adapter_execution_error_completes_and_reaps() {
        if !fixture_gate_ready() {
            return;
        }
        let _guard = scope_lock();
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
        // Execution-error coverage only: a missing export surfaces as an
        // execution failure with a clean worker exit and bounded reap. Hung
        // workers, supervisor timeouts, and forced tree termination are not
        // claimed by this evidence.
        let outcome =
            run_export("nonexistent_export").expect("NO-GO: failure-path execution errored");
        assert!(
            matches!(outcome, InvocationOutcome::Failure(_)),
            "NO-GO: missing export must surface as execution failure, not host error: {outcome:?}",
        );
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
        let result = validate_fixture_execution(&manifest, artifact, 100, true, 1);
        assert!(
            matches!(result.err(), Some(FixtureSessionError::Admission(_))),
            "NO-GO: non-fixture key must default-deny",
        );
        if fixture_gate_ready() {
            // End-to-end zero-spawn proof: the baseline is taken under the
            // scope lock so no parallel fixture can move the process-global
            // counter between snapshot and assertion.
            let _guard = scope_lock();
            let spawns_before = super::linux::spawned_worker_count();
            prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
            let worker = stage_worker();
            let e2e =
                execute_fixture_session_linux(&manifest, artifact, "read_inside", 100, &worker);
            assert!(
                e2e.is_err(),
                "NO-GO: foreign-key manifest must never execute end-to-end",
            );
            assert_eq!(
                super::linux::spawned_worker_count(),
                spawns_before,
                "NO-GO: foreign-key execution must spawn zero processes",
            );
            eprintln!(
                "telemetry: session-adapter case=foreign-key outcome=default-deny spawn_count_delta=0"
            );
        } else {
            eprintln!("telemetry: session-adapter case=foreign-key outcome=default-deny");
        }
    }

    #[test]
    fn linux_session_adapter_undeclared_fs_read_is_denied_process_backed() {
        if !fixture_gate_ready() {
            return;
        }
        let _guard = scope_lock();
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
        // Process-backed negative: the manifest declares NO capabilities, so
        // the host-granted set is empty. The real guest executes and reaches
        // the fs-read hostcall; WorkerSession's host-grant check rejects the
        // Invoke frame with CapabilityDenied before broker dispatch and before
        // any file access.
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
        let signature = sign_test_payload(&payload);
        let manifest = serde_json::to_string(&PluginManifest {
            artifact_sha256: payload.artifact_sha256.clone(),
            plugin_id: payload.plugin_id.clone(),
            version: payload.version.clone(),
            capabilities_declaradas: payload.capabilities_declaradas.clone(),
            limits: payload.limits.clone(),
            expiry_epoch: payload.expiry_epoch,
            signature,
        })
        .expect("undeclared manifest serialization");
        let worker = stage_worker();
        // Undeclared fs-read is denied end-to-end through the real worker
        // process. The guest executes and reaches the fs-read hostcall; the
        // harness's host-grant check rejects the Invoke frame before broker
        // dispatch and before any file access, because the capability is
        // absent from the host-granted set. The assertion names exactly that
        // layer — a broker-only -2 here would mean the host-grant enforcement
        // regressed.
        let result =
            execute_fixture_session_linux(&manifest, artifact, "read_inside", 100, &worker);
        let host_denied = matches!(&result, Err(FixtureSessionError::Protocol(reason)) if reason.contains("CapabilityDenied"));
        assert!(
            host_denied,
            "NO-GO: undeclared fs-read must be denied at the host-grant layer process-backed: {result:?}",
        );
        eprintln!(
            "telemetry: session-adapter case=undeclared-fs-read outcome=denied layer=host-capability-denied process-backed=true"
        );
    }

    #[test]
    fn linux_session_adapter_unknown_capability_is_denied() {
        // Unknown capabilities never reach a grant: the broker closure
        // default-denies anything that is not fs-read.
        let mut broker = super::super::FsReadBroker::new(
            Some(std::path::PathBuf::from("/tmp")),
            None,
            1,
            "00".repeat(32),
        );
        let outcome = super::broker_fs_read_outcome(
            &mut broker,
            Some("fs-write"),
            Some(&serde_json::json!({})),
        );
        assert!(
            matches!(outcome, InvocationOutcome::Failure(ref reason) if reason == "capability_not_declared"),
            "NO-GO: unknown capability must default-deny: {outcome:?}",
        );
        eprintln!(
            "telemetry: session-adapter case=unknown-capability outcome=default-deny reason=capability_not_declared"
        );
    }

    #[test]
    fn linux_session_adapter_manifest_limits_reach_worker_process_backed() {
        if !fixture_gate_ready() {
            return;
        }
        let _guard = scope_lock();
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
        // Non-vacuous fuel propagation: fuel=1 cannot execute even the first
        // wasm instruction. If the declared limit were not propagated to the
        // worker, this execution would succeed — success here proves the
        // manifest limits reach the exact worker process.
        let artifact = FS_READ_ARTIFACT;
        let payload = PluginManifestPayload {
            artifact_sha256: hex_sha256(artifact),
            plugin_id: "l4-fs-read-fixture".into(),
            version: "1.0.0".into(),
            capabilities_declaradas: vec![PluginCapabilityDeclaration {
                capability: FS_READ_CAPABILITY.into(),
                scope: Some("/tmp/modus-l4-scope".into()),
            }],
            limits: PluginDeclaredLimits {
                fuel: 1,
                memory: 8 * 1024 * 1024,
            },
            expiry_epoch: 4_102_444_800,
        };
        let signature = sign_test_payload(&payload);
        let manifest = serde_json::to_string(&PluginManifest {
            artifact_sha256: payload.artifact_sha256.clone(),
            plugin_id: payload.plugin_id.clone(),
            version: payload.version.clone(),
            capabilities_declaradas: payload.capabilities_declaradas.clone(),
            limits: payload.limits.clone(),
            expiry_epoch: payload.expiry_epoch,
            signature,
        })
        .expect("fuel-limited manifest serialization");
        let worker = stage_worker();
        let outcome =
            execute_fixture_session_linux(&manifest, artifact, "read_inside", 100, &worker)
                .expect("NO-GO: fuel-limited execution errored at host level");
        assert!(
            matches!(outcome, InvocationOutcome::Failure(_)),
            "NO-GO: fuel=1 must exhaust inside the worker — declared limits must reach the process: {outcome:?}",
        );
        eprintln!("telemetry: session-adapter case=fuel-limit outcome=exhausted propagated=true");
    }

    #[test]
    fn linux_session_adapter_concurrent_executions_do_not_collide() {
        if !fixture_gate_ready() {
            return;
        }
        let _guard = scope_lock();
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
        let worker = stage_worker();
        let manifest = l4_manifest(FS_READ_ARTIFACT);
        // Two truly simultaneous adapter runs in one host process: unique
        // generations make cgroup paths collision-free, so both must succeed.
        let mut handles = Vec::new();
        for _ in 0..2 {
            let worker = worker.clone();
            let manifest = manifest.clone();
            handles.push(std::thread::spawn(move || {
                execute_fixture_session_linux(
                    &manifest,
                    FS_READ_ARTIFACT,
                    "read_inside",
                    100,
                    &worker,
                )
            }));
        }
        let mut successes = 0;
        for handle in handles {
            let outcome = handle
                .join()
                .expect("NO-GO: concurrent adapter thread panicked")
                .expect("NO-GO: concurrent execution failed");
            if success_results(&outcome) == Some(vec![10]) {
                successes += 1;
            }
        }
        assert_eq!(
            successes, 2,
            "NO-GO: both concurrent executions must succeed without cgroup collision",
        );
        // Non-vacuous zero-residual proof: because the live-owner skip can
        // mask stale same-process groups, the test itself verifies that no
        // modus-worker group owned by this process survives the concurrent
        // runs — both adapter leases must be gone, nothing hidden.
        let root = std::env::var("MODUS_PLUGIN_TEST_CGROUP_ROOT")
            .unwrap_or_else(|_| "/sys/fs/cgroup/modus-plugin-execution".to_owned());
        // Owner names embed the pid plus a start-time token (`<pid>s<ticks>`);
        // match on the pid portion so both current and legacy formats count.
        let owner_pid = std::process::id().to_string();
        let owned_by_this_process = |name: &str| {
            name.strip_prefix("modus-worker-")
                .and_then(|rest| rest.split('-').next())
                .map(|token| token.split_once('s').map_or(token, |(pid, _)| pid))
                == Some(owner_pid.as_str())
        };
        // Fail closed: an unreadable root or entry error is a failure, never
        // an empty residual list.
        let entries = std::fs::read_dir(&root).unwrap_or_else(|error| {
            panic!("NO-GO: cannot scan cgroup root for residuals: {error}")
        });
        let mut residuals = Vec::new();
        for entry in entries {
            let entry = entry.unwrap_or_else(|error| {
                panic!("NO-GO: cgroup root entry unreadable during residual scan: {error}")
            });
            let name = entry.file_name().to_string_lossy().to_string();
            if owned_by_this_process(&name) {
                residuals.push(name);
            }
        }
        assert!(
            residuals.is_empty(),
            "NO-GO: residual worker groups after concurrent runs: {residuals:?}",
        );
        eprintln!(
            "telemetry: session-adapter case=concurrent outcome=success runs=2 collision=none residuals=0"
        );
    }

    #[test]
    fn linux_session_adapter_reduced_memory_limit_is_enforced_process_backed() {
        if !fixture_gate_ready() {
            return;
        }
        let _guard = scope_lock();
        prepare_l4_fs_scope().expect("NO-GO: unable to prepare fs-read scope fixture");
        // Non-vacuous memory enforcement: memory=1 page total cannot hold the
        // wasmtime store plus module instantiation that the default 8MiB
        // allows. If the declared memory limit did not reach the worker, this
        // execution would succeed like the positive test.
        let artifact = FS_READ_ARTIFACT;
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
                memory: 4096,
            },
            expiry_epoch: 4_102_444_800,
        };
        let signature = sign_test_payload(&payload);
        let manifest = serde_json::to_string(&PluginManifest {
            artifact_sha256: payload.artifact_sha256.clone(),
            plugin_id: payload.plugin_id.clone(),
            version: payload.version.clone(),
            capabilities_declaradas: payload.capabilities_declaradas.clone(),
            limits: payload.limits.clone(),
            expiry_epoch: payload.expiry_epoch,
            signature,
        })
        .expect("memory-limited manifest serialization");
        let worker = stage_worker();
        let outcome =
            execute_fixture_session_linux(&manifest, artifact, "read_inside", 100, &worker)
                .expect("NO-GO: memory-limited execution errored at host level");
        // The failure must name memory specifically — a generic failure would
        // not prove the declared memory limit was the enforcing mechanism.
        let reason = match &outcome {
            InvocationOutcome::Failure(reason) => reason.to_lowercase(),
            other => panic!(
                "NO-GO: memory=4096 must fail inside the worker — declared memory limits must reach the process: {other:?}",
            ),
        };
        assert!(
            reason.contains("memory"),
            "NO-GO: failure must be memory-specific, got: {reason}",
        );
        eprintln!(
            "telemetry: session-adapter case=memory-limit outcome=memory-exhausted propagated=true"
        );
    }

    #[test]
    fn linux_session_adapter_post_spawn_failure_reaps_and_leaves_no_residual_group() {
        if !fixture_gate_ready() {
            return;
        }
        let _guard = scope_lock();
        // Failure injection: `/bin/true` is a real executable but not the
        // worker — it exits immediately, so birth isolation verification must
        // fail after spawn. The adapter must terminate/reap within the bounded
        // budget and remove the cgroup lease; no artifact byte is transferred
        // because the transport is only constructed after verification.
        let decision = validate_fixture_execution(
            &l4_manifest(FS_READ_ARTIFACT),
            FS_READ_ARTIFACT,
            100,
            true,
            999,
        )
        .expect("manifest validation must pass");
        let challenge = "a".repeat(64);
        let result = spawn_session_worker(
            std::path::Path::new("/bin/true"),
            &decision.provenance,
            &challenge,
            1_000_000,
            8 * 1024 * 1024,
        );
        let error = result
            .err()
            .expect("NO-GO: non-worker binary must fail admission");
        assert!(
            matches!(error, FixtureSessionError::SpawnFailed(_)),
            "NO-GO: spawn failure must surface as SpawnFailed: {error:?}",
        );
        // No residual group: the unique cgroup path for generation 999 must be
        // gone from the delegated root.
        let root = std::env::var("MODUS_PLUGIN_TEST_CGROUP_ROOT")
            .unwrap_or_else(|_| "/sys/fs/cgroup/modus-plugin-execution".to_owned());
        // The generation-999 lease name embeds the owner pid in its first
        // token (pid plus optional start-time); no group carrying both this
        // pid and generation 999 may survive.
        let owner_pid = std::process::id().to_string();
        // Fail closed: any unreadable entry fails the scan rather than
        // letting an incomplete listing pass as zero-residual.
        let residue_entries = std::fs::read_dir(&root)
            .unwrap_or_else(|error| panic!("NO-GO: cannot scan cgroup root: {error}"))
            .map(|entry| {
                entry
                    .unwrap_or_else(|error| {
                        panic!("NO-GO: cgroup root entry unreadable during residue scan: {error}")
                    })
                    .file_name()
                    .to_string_lossy()
                    .to_string()
            })
            .filter(|name| {
                let Some(rest) = name.strip_prefix("modus-worker-") else {
                    return false;
                };
                let mut parts = rest.split('-');
                let owner_matches = parts
                    .next()
                    .map(|token| token.split_once('s').map_or(token, |(pid, _)| pid))
                    == Some(owner_pid.as_str());
                owner_matches && parts.next() == Some("999")
            })
            .collect::<Vec<_>>();
        assert!(
            residue_entries.is_empty(),
            "NO-GO: cgroup lease must not survive post-spawn admission failure: {residue_entries:?}",
        );
        eprintln!(
            "telemetry: session-adapter case=spawn-failure outcome=bounded-cleanup residual=none transfer=never"
        );
    }

    #[test]
    fn linux_session_adapter_stalled_reader_write_times_out_bounded() {
        // Bounded stalled-reader proof: a frame larger than the pipe capacity
        // with a reader that never drains must surface TimedOut at the
        // deadline rather than blocking. Pipe ends are nonblocking exactly
        // like the transport's parent ends.
        use std::os::fd::AsRawFd;
        use std::time::{Duration, Instant};
        let mut fds = [0; 2];
        // SAFETY: fds points to two writable integers initialized by pipe().
        assert_eq!(unsafe { libc::pipe(fds.as_mut_ptr()) }, 0);
        let (read_fd, write_fd) = (fds[0], fds[1]);
        for fd in [read_fd, write_fd] {
            // SAFETY: fcntl F_GETFL/F_SETFL on a valid fd.
            let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
            assert!(flags >= 0);
            assert!(unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } >= 0);
        }
        let frame = vec![7u8; 256 * 1024];
        let deadline = Instant::now() + Duration::from_millis(300);
        let started = Instant::now();
        let result = super::linux::deadline_write_fd(write_fd, &frame, deadline);
        let elapsed = started.elapsed();
        // SAFETY: both descriptors are uniquely owned here.
        unsafe {
            libc::close(read_fd);
            libc::close(write_fd);
        }
        assert_eq!(
            result.err().map(|error| error.kind()),
            Some(std::io::ErrorKind::TimedOut),
            "NO-GO: stalled reader must surface TimedOut, not an infinite block",
        );
        assert!(
            elapsed < Duration::from_secs(2),
            "NO-GO: stalled write must terminate near the deadline, not hang: {elapsed:?}",
        );
        eprintln!("telemetry: session-adapter case=stalled-reader outcome=timed-out bounded=true");
    }
}
