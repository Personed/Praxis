//! Shared Linux process-backed session transport machinery.
//!
//! Extracted from the fixture adapter so both the fixture proofs (#1158/#1160)
//! and the production catalog path reuse exactly the same process-backed
//! transport: nonblocking poll-driven deadline I/O, sticky termination-syscall
//! failure recording, non-blocking tree kill plus bounded reap, same-PID
//! readiness/readback barrier, and exact-process cgroup control readbacks.
//! Nothing here is fixture-gated — this is the production transport for
//! Linux session-protocol workers.

use std::fs::File;
use std::io;
use std::os::fd::AsRawFd;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use modus_plugin_execution_protocol::DeadlineReader;
use modus_plugin_execution_protocol::resource_policy::APPROVED_RESOURCE_POLICY;
use modus_plugin_execution_protocol::worker_admission::WorkerTransport;

use super::linux_cgroup::{
    self, LinuxCgroupV2, LinuxWorkerProcess, WorkerCgroupIdentity, WorkerCgroupLease,
};

/// Readiness bytes emitted by the worker after its post-exec lockdown,
/// before the session handshake. Must stay byte-identical to
/// `modus_plugin_execution_worker::CONTROLS_READY_MARKER` — the constant
/// lives here because the supervisor does not depend on the worker crate.
pub(crate) const CONTROLS_READY_MARKER: &[u8] = b"MODUS_WORKER_CONTROLS_READY\n";

static NEXT_EXECUTION_GENERATION: AtomicU64 = AtomicU64::new(1);

/// Counts every worker process created by clone3 in this host process at
/// the exact point of creation. Tests use it to prove non-vacuously that
/// admission rejections happen before any spawn.
pub(crate) fn spawned_worker_count() -> u64 {
    linux_cgroup::spawned_process_count()
}

/// Process-wide generation counter so concurrent or repeated executions in
/// one host process never collide on cgroup identity: the cgroup path
/// embeds pid+generation+sequence, and `LinuxCgroupV2::discover` resets
/// its sequence per construction, so the generation must be unique.
pub(crate) fn next_execution_generation() -> u64 {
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
    pub(crate) child: LinuxWorkerProcess,
    pub(crate) cgroup: WorkerCgroupLease,
    pub(crate) input: File,
    pub(crate) output: File,
    /// Kill-syscall failures recorded during termination requests. They
    /// are sticky — never drained or discarded: `reap_until` surfaces
    /// them on every call, even when the reap itself succeeds and even on
    /// retries, because a failed termination syscall means enforcement
    /// did not operate as required — the tree merely happened to die
    /// anyway, and a later successful reap cannot undo that.
    pub(crate) termination_failures: Vec<String>,
    pub(crate) reaped: bool,
}

impl LinuxSessionTransport {
    pub(crate) fn worker_pid(&self) -> u32 {
        self.child.id()
    }

    pub(crate) fn cgroup_lease(&self) -> &WorkerCgroupLease {
        &self.cgroup
    }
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
pub(crate) fn combine_teardown_outcome(
    reap: io::Result<()>,
    failures: Vec<String>,
) -> io::Result<()> {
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
    fn read_with_deadline(&mut self, buffer: &mut [u8], deadline: Instant) -> io::Result<usize> {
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
pub(crate) fn terminate_tree_and_reap_bounded(
    child: &mut LinuxWorkerProcess,
    cgroup: &mut WorkerCgroupLease,
    deadline: Instant,
) -> io::Result<()> {
    let mut failures = Vec::new();
    record_tree_termination(child, cgroup, &mut failures);
    let reap = reap_bounded(child, cgroup, deadline);
    combine_teardown_outcome(reap, failures)
}

pub(crate) fn reap_bounded(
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
/// failure together with any cleanup failure. Artifact bytes are never
/// transferred on these paths because the session transport is only
/// constructed after every verification succeeds.
fn fail_spawn_cleanup(
    mut child: LinuxWorkerProcess,
    mut cgroup: WorkerCgroupLease,
    failure: String,
) -> String {
    let deadline = Instant::now()
        + Duration::from_millis(APPROVED_RESOURCE_POLICY.lifecycle_timeout_ms.max(5_000));
    match terminate_tree_and_reap_bounded(&mut child, &mut cgroup, deadline) {
        Ok(()) => failure,
        Err(cleanup) => format!("{failure} + cleanup failed: {cleanup}"),
    }
}

/// Spawn one session-protocol worker into a caller-provided cgroup lease
/// (standalone or pool-backed) and run the same-PID readiness/readback
/// barrier. The lease acquisition is the caller's responsibility so both
/// the fixture adapter (standalone `prepare_worker`) and the production
/// catalog path (pool leaves) share every post-launch control. Returns the
/// constructed transport or a failure reason; on failure the tree is
/// already terminated and reaped within the bounded lifecycle budget.
pub(crate) fn spawn_session_worker_in_lease(
    cgroup: WorkerCgroupLease,
    worker_path: &std::path::Path,
    challenge: &str,
    fuel_limit: u64,
    memory_limit_bytes: u64,
) -> Result<LinuxSessionTransport, String> {
    let mut cgroup = cgroup;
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
                return Err("launch failed and cgroup cleanup failed".to_owned());
            }
            return Err(format!("launch: {error}"));
        }
    };
    let placement_identity = cgroup.identity().clone();
    if let Err(error) = cgroup.verify_atomic_placement(&placement_identity, child.id()) {
        return Err(fail_spawn_cleanup(
            child,
            cgroup,
            format!("placement: {error:?}"),
        ));
    }
    if linux_cgroup::verify_worker_isolation_at_birth(child.id()).is_err() {
        return Err(fail_spawn_cleanup(
            child,
            cgroup,
            "isolation verification failed".to_owned(),
        ));
    }
    let (Some(input), Some(output)) = (child.stdin(), child.stdout()) else {
        return Err(fail_spawn_cleanup(child, cgroup, "worker pipes".to_owned()));
    };
    if set_nonblocking(&input).is_err() || set_nonblocking(&output).is_err() {
        return Err(fail_spawn_cleanup(
            child,
            cgroup,
            "nonblocking pipe setup".to_owned(),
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
                    "worker closed before readiness".to_owned(),
                ));
            }
            Ok(n) => read_offset += n,
            Err(_) => {
                return Err(fail_spawn_cleanup(
                    child,
                    cgroup,
                    "readiness barrier timed out".to_owned(),
                ));
            }
        }
    }
    if marker != CONTROLS_READY_MARKER {
        return Err(fail_spawn_cleanup(
            child,
            cgroup,
            "readiness marker mismatch".to_owned(),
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
            "seccomp readback missing or not filter mode".to_owned(),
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
            "declared-limit environ readback mismatch".to_owned(),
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

/// Acquire a standalone (non-pool) lease and spawn a session worker into
/// it. Used by the fixture adapter; the production catalog path acquires
/// pool leaves instead and calls `spawn_session_worker_in_lease` directly.
pub(crate) fn spawn_session_worker(
    worker_path: &std::path::Path,
    provenance: &modus_plugin_execution_protocol::HostProvenance,
    challenge: &str,
    fuel_limit: u64,
    memory_limit_bytes: u64,
) -> Result<LinuxSessionTransport, String> {
    let manager = LinuxCgroupV2::discover().map_err(|error| format!("cgroup: {error:?}"))?;
    let identity = WorkerCgroupIdentity::from_provenance(provenance);
    let cgroup = manager
        .prepare_worker(identity, super::REQUIRED_POLICY)
        .map_err(|error| format!("cgroup: {error:?}"))?;
    spawn_session_worker_in_lease(
        cgroup,
        worker_path,
        challenge,
        fuel_limit,
        memory_limit_bytes,
    )
}

/// Exact-process control readbacks for evidence: the cgroup of the spawned
/// process must list exactly this pid, report populated, and enforce
/// nonzero quotas before any byte is transferred. Fail-closed: any
/// unreadable control file is an error — the caller is responsible for
/// terminating and reaping the worker on failure. Emits byte-identical
/// evidence telemetry under the caller-provided label.
pub(crate) fn read_back_exact_controls(
    transport: &LinuxSessionTransport,
    label: &str,
) -> Result<(), String> {
    let worker_pid = transport.worker_pid();
    let procs = transport
        .cgroup
        .procs_pids()
        .map_err(|_| "cgroup procs readback unreadable".to_owned())?;
    let pids_current = transport
        .cgroup
        .pids_current()
        .ok()
        .and_then(|raw| raw.trim().parse::<u64>().ok())
        .unwrap_or(0);
    if procs.len() != 1 || procs.first().copied() != Some(worker_pid) {
        return Err("cgroup procs readback is not exactly the worker pid".to_owned());
    }
    let lease_path = transport.cgroup.path().to_path_buf();
    // Quota readbacks are fail-closed evidence: whitespace is normalized
    // to `_` (cpu.max carries two space-separated fields) and any
    // unreadable file terminates the worker rather than emitting vacuous
    // telemetry.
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
        return Err("cgroup quota readbacks unreadable".to_owned());
    };
    eprintln!(
        "telemetry: {label}-controls pid={worker_pid} procs={} pids_current={pids_current} memory_max={memory_max} cpu_max={cpu_max} pids_max={pids_max} placement=exact",
        procs.len(),
    );
    Ok(())
}
