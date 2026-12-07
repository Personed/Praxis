use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::process::ExitStatusExt;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use modus_plugin_execution_protocol::HostProvenance;
use modus_plugin_execution_protocol::resource_policy::ResourcePolicy;

const REQUIRED_CONTROLLERS: [&str; 3] = ["cpu", "memory", "pids"];
const CPU_PERIOD_MICROS: u64 = 100_000;
const BASIS_POINTS_PER_CORE: u64 = 10_000;
const WORKER_BOOTSTRAP_CHALLENGE_ENV: &str = "MODUS_WORKER_BOOTSTRAP_CHALLENGE";
const PRE_EXEC_FAILURE_EXIT_CODE: i32 = 126;
const EXEC_FAILURE_EXIT_CODE: i32 = 127;
const PR_SET_NO_NEW_PRIVS: libc::c_int = 38;
const PR_GET_NO_NEW_PRIVS: libc::c_int = 39;
const PR_CAP_AMBIENT: libc::c_int = 47;
const PR_CAP_AMBIENT_CLEAR_ALL: libc::c_ulong = 4;
const WORKER_FILE_DESCRIPTOR_LIMIT: u64 = 64;
const LINUX_CAPABILITY_VERSION_3: u32 = 0x2008_0522;
const AGGREGATE_WORKER_MEMORY_BYTES: u64 = 512 * 1024 * 1024;
const MAX_AGGREGATE_WORKERS: u64 = 4;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct WorkerCgroupIdentity {
    plugin_id: String,
    session_id: String,
    workspace_id: String,
    run_id: String,
    generation: u64,
}

impl WorkerCgroupIdentity {
    pub(super) fn new(
        plugin_id: impl Into<String>,
        session_id: impl Into<String>,
        workspace_id: impl Into<String>,
        run_id: impl Into<String>,
        generation: u64,
    ) -> Self {
        Self {
            plugin_id: plugin_id.into(),
            session_id: session_id.into(),
            workspace_id: workspace_id.into(),
            run_id: run_id.into(),
            generation,
        }
    }

    pub(super) fn from_provenance(provenance: &HostProvenance) -> Self {
        Self::new(
            provenance.plugin_id(),
            provenance.session_id(),
            provenance.workspace_id(),
            provenance.run_id(),
            provenance.generation(),
        )
    }

    fn generation(&self) -> u64 {
        self.generation
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum CgroupV2Error {
    UnifiedHierarchyUnavailable,
    DelegationUnavailable,
    ControllerUnavailable,
    InvalidPolicy,
    LimitApplyFailed,
    ProcessPlacementVerificationFailed,
    IsolationVerificationFailed,
    IdentityMismatch,
    CleanupFailed,
}

pub(super) trait CgroupV2Fs: Send + Sync {
    fn read_text(&self, path: &Path) -> io::Result<String>;
    fn write_text(&self, path: &Path, contents: &str) -> io::Result<()>;
    fn create_dir(&self, path: &Path) -> io::Result<()>;
    fn remove_dir(&self, path: &Path) -> io::Result<()>;
    fn child_directories(&self, path: &Path) -> io::Result<Vec<PathBuf>>;
    fn open_directory(&self, path: &Path) -> io::Result<OwnedFd>;
}

struct SystemCgroupV2Fs;

impl CgroupV2Fs for SystemCgroupV2Fs {
    fn read_text(&self, path: &Path) -> io::Result<String> {
        fs::read_to_string(path)
    }

    fn write_text(&self, path: &Path, contents: &str) -> io::Result<()> {
        let mut file = OpenOptions::new().write(true).open(path)?;
        file.write_all(contents.as_bytes())
    }

    fn create_dir(&self, path: &Path) -> io::Result<()> {
        fs::create_dir(path)
    }

    fn remove_dir(&self, path: &Path) -> io::Result<()> {
        fs::remove_dir(path)
    }

    fn child_directories(&self, path: &Path) -> io::Result<Vec<PathBuf>> {
        fs::read_dir(path)?
            .filter_map(|entry| match entry {
                Ok(entry) => match entry.file_type() {
                    Ok(file_type) if file_type.is_dir() => Some(Ok(entry.path())),
                    Ok(_) => None,
                    Err(error) => Some(Err(error)),
                },
                Err(error) => Some(Err(error)),
            })
            .collect()
    }

    fn open_directory(&self, path: &Path) -> io::Result<OwnedFd> {
        use std::os::unix::fs::OpenOptionsExt;

        OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_CLOEXEC)
            .open(path)
            .map(Into::into)
    }
}

pub(super) struct LinuxCgroupV2 {
    delegated_root: PathBuf,
    fs: Arc<dyn CgroupV2Fs>,
    next_group_id: AtomicU64,
}

impl LinuxCgroupV2 {
    pub(super) fn discover() -> Result<Self, CgroupV2Error> {
        let fs = Arc::new(SystemCgroupV2Fs);
        let discovery = discover_current_cgroup()?;
        auto_provision_delegated_root(
            fs.as_ref(),
            &discovery.delegated_root,
            discovery.current.as_deref(),
        )?;
        Ok(Self {
            delegated_root: discovery.delegated_root,
            fs,
            next_group_id: AtomicU64::new(0),
        })
    }

    #[cfg(test)]
    fn with_delegated_root(delegated_root: PathBuf, fs: Arc<dyn CgroupV2Fs>) -> Self {
        Self {
            delegated_root,
            fs,
            next_group_id: AtomicU64::new(0),
        }
    }

    pub(super) fn prepare_worker(
        &self,
        identity: WorkerCgroupIdentity,
        policy: ResourcePolicy,
    ) -> Result<WorkerCgroupLease, CgroupV2Error> {
        let limits = CgroupLimits::from_policy(policy)?;
        self.require_delegated_controllers()?;
        let existing_groups = self
            .fs
            .child_directories(&self.delegated_root)
            .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
        if existing_groups.iter().any(|path| {
            path.file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("modus-worker-"))
        }) {
            self.cleanup_abandoned_worker_groups(&existing_groups)?;
        }

        let path = self.next_worker_path(identity.generation());
        self.fs
            .create_dir(&path)
            .map_err(|_| CgroupV2Error::DelegationUnavailable)?;

        let configured = self.configure_worker(&path, limits);
        if let Err(error) = configured {
            if remove_empty_group(self.fs.as_ref(), &path).is_err() {
                return Err(CgroupV2Error::CleanupFailed);
            }
            return Err(error);
        }

        let cgroup_fd = match self.fs.open_directory(&path) {
            Ok(fd) => fd,
            Err(_) => {
                return if remove_empty_group(self.fs.as_ref(), &path).is_ok() {
                    Err(CgroupV2Error::DelegationUnavailable)
                } else {
                    Err(CgroupV2Error::CleanupFailed)
                };
            }
        };
        Ok(WorkerCgroupLease {
            fs: Arc::clone(&self.fs),
            cgroup_fd,
            path,
            identity,
            process_id: None,
            pool_worker_count: None,
            removed: false,
        })
    }

    pub(super) fn delegated_root(&self) -> &Path {
        &self.delegated_root
    }

    pub(super) fn subtree_control_readback(&self) -> Result<String, CgroupV2Error> {
        self.fs
            .read_text(&self.delegated_root.join("cgroup.subtree_control"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)
    }

    pub(super) fn require_delegated_controllers(&self) -> Result<(), CgroupV2Error> {
        let available = self
            .fs
            .read_text(&self.delegated_root.join("cgroup.controllers"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
        let enabled = self
            .fs
            .read_text(&self.delegated_root.join("cgroup.subtree_control"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
        let available = tokens(&available);
        let enabled = tokens(&enabled);
        if REQUIRED_CONTROLLERS
            .iter()
            .all(|controller| available.contains(controller) && enabled.contains(controller))
        {
            Ok(())
        } else {
            Err(CgroupV2Error::ControllerUnavailable)
        }
    }

    fn cleanup_abandoned_worker_groups(
        &self,
        existing_groups: &[PathBuf],
    ) -> Result<(), CgroupV2Error> {
        for path in existing_groups.iter().filter(|path| {
            path.file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("modus-worker-"))
        }) {
            let (owner_pid, owner_starttime) =
                worker_owner_identity(path).ok_or(CgroupV2Error::CleanupFailed)?;
            if owner_is_live_host(owner_pid, owner_starttime)? {
                // A group whose owner host process is the same live process
                // that created it (verified by pid plus start-time, so pid
                // reuse cannot impersonate the owner) is that host's own
                // responsibility: it is either an active concurrent execution
                // — which must be legitimate, since one host runs several
                // workers simultaneously — or leased in-process where the
                // owner reaps it. Abandoned-group recovery only applies across
                // process death; erroring here would make concurrent
                // executions in one host structurally impossible.
                continue;
            }
            remove_empty_group(self.fs.as_ref(), path)?;
        }
        Ok(())
    }

    fn configure_worker(&self, path: &Path, limits: CgroupLimits) -> Result<(), CgroupV2Error> {
        configure_worker_fs(self.fs.as_ref(), path, limits)
    }

    pub(super) fn prepare_worker_pool(
        &self,
        identity: WorkerCgroupIdentity,
    ) -> Result<WorkerPoolCgroupLease, CgroupV2Error> {
        self.require_delegated_controllers()?;
        let sequence = self.next_group_id.fetch_add(1, Ordering::Relaxed);
        let path = self.delegated_root.join(format!(
            "modus-worker-pool-{}-{}-{sequence}",
            owner_token(),
            identity.generation()
        ));
        self.fs
            .create_dir(&path)
            .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
        let result = (|| {
            self.fs
                .write_text(&path.join("cgroup.subtree_control"), "+cpu +memory +pids")
                .map_err(|_| CgroupV2Error::LimitApplyFailed)?;
            let enabled = self
                .fs
                .read_text(&path.join("cgroup.subtree_control"))
                .map_err(|_| CgroupV2Error::LimitApplyFailed)?;
            if !REQUIRED_CONTROLLERS
                .iter()
                .all(|controller| tokens(&enabled).contains(controller))
            {
                return Err(CgroupV2Error::ControllerUnavailable);
            }
            let expected = AGGREGATE_WORKER_MEMORY_BYTES.to_string();
            self.fs
                .write_text(&path.join("memory.max"), &expected)
                .map_err(|_| CgroupV2Error::LimitApplyFailed)?;
            let actual = self
                .fs
                .read_text(&path.join("memory.max"))
                .map_err(|_| CgroupV2Error::LimitApplyFailed)?;
            if actual.trim() != expected {
                return Err(CgroupV2Error::LimitApplyFailed);
            }
            self.fs
                .write_text(&path.join("memory.swap.max"), "0")
                .map_err(|_| CgroupV2Error::LimitApplyFailed)?;
            let swap = self
                .fs
                .read_text(&path.join("memory.swap.max"))
                .map_err(|_| CgroupV2Error::LimitApplyFailed)?;
            if swap.trim() != "0" {
                return Err(CgroupV2Error::LimitApplyFailed);
            }
            Ok(())
        })();
        if let Err(error) = result {
            if remove_empty_group(self.fs.as_ref(), &path).is_err() {
                return Err(CgroupV2Error::CleanupFailed);
            }
            return Err(error);
        }
        Ok(WorkerPoolCgroupLease {
            fs: Arc::clone(&self.fs),
            path,
            next_worker: AtomicU64::new(0),
            worker_count: Arc::new(AtomicU64::new(0)),
            removed: false,
        })
    }

    #[cfg(test)]
    fn prepare_worker_pool_for_test(
        &self,
        identity: WorkerCgroupIdentity,
    ) -> Result<WorkerPoolCgroupLease, CgroupV2Error> {
        self.prepare_worker_pool(identity)
    }
    fn next_worker_path(&self, generation: u64) -> PathBuf {
        let sequence = self.next_group_id.fetch_add(1, Ordering::Relaxed);
        self.delegated_root.join(format!(
            "modus-worker-{}-{generation}-{sequence}",
            owner_token()
        ))
    }

    #[cfg(test)]
    fn worker_path_for_test(&self, generation: u64) -> PathBuf {
        self.delegated_root
            .join(format!("modus-worker-{}-{generation}-0", owner_token()))
    }
}

fn configure_worker_fs(
    fs: &dyn CgroupV2Fs,
    path: &Path,
    limits: CgroupLimits,
) -> Result<(), CgroupV2Error> {
    let controllers = fs
        .read_text(&path.join("cgroup.controllers"))
        .map_err(|_| CgroupV2Error::ControllerUnavailable)?;
    let controllers = tokens(&controllers);
    if !REQUIRED_CONTROLLERS
        .iter()
        .all(|controller| controllers.contains(controller))
    {
        return Err(CgroupV2Error::ControllerUnavailable);
    }

    for (name, expected) in [
        ("memory.max", limits.memory_bytes.to_string()),
        (
            "cpu.max",
            format!("{} {CPU_PERIOD_MICROS}", limits.cpu_quota_micros),
        ),
        ("pids.max", limits.max_tasks.to_string()),
    ] {
        let control = path.join(name);
        fs.write_text(&control, &expected)
            .map_err(|_| CgroupV2Error::LimitApplyFailed)?;
        let actual = fs
            .read_text(&control)
            .map_err(|_| CgroupV2Error::LimitApplyFailed)?;
        if actual.trim() != expected {
            return Err(CgroupV2Error::LimitApplyFailed);
        }
    }
    Ok(())
}

pub(super) struct WorkerPoolCgroupLease {
    fs: Arc<dyn CgroupV2Fs>,
    path: PathBuf,
    next_worker: AtomicU64,
    worker_count: Arc<AtomicU64>,
    removed: bool,
}

impl WorkerPoolCgroupLease {
    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    pub(super) fn prepare_worker(
        &self,
        identity: WorkerCgroupIdentity,
        policy: ResourcePolicy,
    ) -> Result<WorkerCgroupLease, CgroupV2Error> {
        if self
            .worker_count
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |count| {
                (count < MAX_AGGREGATE_WORKERS).then_some(count + 1)
            })
            .is_err()
        {
            return Err(CgroupV2Error::InvalidPolicy);
        }
        let limits = match CgroupLimits::from_policy(policy) {
            Ok(limits) => limits,
            Err(error) => {
                self.worker_count.fetch_sub(1, Ordering::SeqCst);
                return Err(error);
            }
        };
        let sequence = self.next_worker.fetch_add(1, Ordering::Relaxed);
        let path = self.path.join(format!(
            "modus-worker-{}-{}-{sequence}",
            owner_token(),
            identity.generation()
        ));
        self.fs
            .create_dir(&path)
            .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
        if let Err(error) = configure_worker_fs(self.fs.as_ref(), &path, limits) {
            self.worker_count.fetch_sub(1, Ordering::SeqCst);
            if remove_empty_group(self.fs.as_ref(), &path).is_err() {
                return Err(CgroupV2Error::CleanupFailed);
            }
            return Err(error);
        }
        let cgroup_fd = match self.fs.open_directory(&path) {
            Ok(fd) => fd,
            Err(_) => {
                self.worker_count.fetch_sub(1, Ordering::SeqCst);
                return if remove_empty_group(self.fs.as_ref(), &path).is_ok() {
                    Err(CgroupV2Error::DelegationUnavailable)
                } else {
                    Err(CgroupV2Error::CleanupFailed)
                };
            }
        };
        Ok(WorkerCgroupLease {
            fs: Arc::clone(&self.fs),
            cgroup_fd,
            path,
            identity,
            process_id: None,
            pool_worker_count: Some(Arc::clone(&self.worker_count)),
            removed: false,
        })
    }

    pub(super) fn memory_evidence(&self) -> Result<(String, String), CgroupV2Error> {
        let current = self
            .fs
            .read_text(&self.path.join("memory.current"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
        let events = self
            .fs
            .read_text(&self.path.join("memory.events"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
        Ok((current, events))
    }

    pub(super) fn cleanup(&mut self) -> Result<(), CgroupV2Error> {
        if self.removed {
            return Ok(());
        }
        remove_empty_group(self.fs.as_ref(), &self.path)?;
        self.removed = true;
        Ok(())
    }
}

pub(super) struct WorkerCgroupLease {
    fs: Arc<dyn CgroupV2Fs>,
    cgroup_fd: OwnedFd,
    path: PathBuf,
    identity: WorkerCgroupIdentity,
    process_id: Option<u32>,
    pool_worker_count: Option<Arc<AtomicU64>>,
    removed: bool,
}

impl WorkerCgroupLease {
    pub(super) fn identity(&self) -> &WorkerCgroupIdentity {
        &self.identity
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    pub(super) fn process_id(&self) -> Option<u32> {
        self.process_id
    }

    pub(super) fn verify_atomic_placement(
        &mut self,
        identity: &WorkerCgroupIdentity,
        process_id: u32,
    ) -> Result<(), CgroupV2Error> {
        if identity != &self.identity
            || process_id == 0
            || self.process_id.is_some()
            || self.removed
        {
            return Err(CgroupV2Error::IdentityMismatch);
        }
        self.process_id = Some(process_id);
        let process_file = self.path.join("cgroup.procs");
        let processes = self
            .fs
            .read_text(&process_file)
            .map_err(|_| CgroupV2Error::ProcessPlacementVerificationFailed)?;
        let populated = self
            .fs
            .read_text(&self.path.join("cgroup.events"))
            .map_err(|_| CgroupV2Error::ProcessPlacementVerificationFailed)?;
        let task_count = self
            .fs
            .read_text(&self.path.join("pids.current"))
            .map_err(|_| CgroupV2Error::ProcessPlacementVerificationFailed)?;
        if parse_pids(&processes) != [process_id]
            || parse_populated(&populated) != Some(true)
            || task_count.trim() != "1"
        {
            return Err(CgroupV2Error::ProcessPlacementVerificationFailed);
        }
        Ok(())
    }

    fn cgroup_fd(&self) -> RawFd {
        self.cgroup_fd.as_raw_fd()
    }

    /// Reads the worker cgroup's memory.events so tests can attribute OOM kills
    /// to the per-worker memory.max limit. Diagnostic evidence only.
    pub(super) fn memory_events(&self) -> Result<String, CgroupV2Error> {
        self.fs
            .read_text(&self.path.join("memory.events"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)
    }

    /// Reads the worker cgroup's memory.current. Diagnostic evidence only.
    pub(super) fn memory_current(&self) -> Result<String, CgroupV2Error> {
        self.fs
            .read_text(&self.path.join("memory.current"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)
    }

    /// Reads the worker cgroup's cpu.stat so tests can attribute throttling to
    /// the per-worker cpu.max quota. Diagnostic evidence only.
    pub(super) fn cpu_stat(&self) -> Result<String, CgroupV2Error> {
        self.fs
            .read_text(&self.path.join("cpu.stat"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)
    }

    /// Reads the worker cgroup's pids.events so tests can attribute fork/task
    /// denials to the per-worker pids.max limit. Diagnostic evidence only.
    pub(super) fn pids_events(&self) -> Result<String, CgroupV2Error> {
        self.fs
            .read_text(&self.path.join("pids.events"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)
    }

    /// Writes cgroup.kill, terminating every task in the worker cgroup with
    /// SIGKILL. Exposed for evidence-capturing lifecycle tests that replicate
    /// the exact production termination sequence step by step.
    pub(super) fn kill_process_tree(&self) -> Result<(), CgroupV2Error> {
        self.fs
            .write_text(&self.path.join("cgroup.kill"), "1")
            .map_err(|_| CgroupV2Error::CleanupFailed)
    }

    /// Reads the live task list of the worker cgroup. Diagnostic evidence only.
    pub(super) fn procs_pids(&self) -> Result<Vec<u32>, CgroupV2Error> {
        let contents = self
            .fs
            .read_text(&self.path.join("cgroup.procs"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
        Ok(parse_pids(&contents))
    }

    /// Reads pids.current of the worker cgroup. Diagnostic evidence only.
    pub(super) fn pids_current(&self) -> Result<String, CgroupV2Error> {
        self.fs
            .read_text(&self.path.join("pids.current"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)
    }

    pub(super) fn cleanup(&mut self) -> Result<(), CgroupV2Error> {
        if self.removed {
            return Ok(());
        }
        remove_empty_group(self.fs.as_ref(), &self.path)?;
        self.removed = true;
        if let Some(count) = &self.pool_worker_count {
            count.fetch_sub(1, Ordering::Relaxed);
        }
        Ok(())
    }
}

pub(super) trait WorkerTerminator {
    fn process_id(&self) -> u32;
    fn terminate_and_reap(&mut self, deadline: Instant) -> Result<(), ()>;
}

impl WorkerTerminator for LinuxWorkerProcess {
    fn process_id(&self) -> u32 {
        self.id()
    }

    fn terminate_and_reap(&mut self, deadline: Instant) -> Result<(), ()> {
        terminate_child_and_reap(self, deadline).map_err(|_| ())
    }
}

pub(super) struct LinuxWorkerProcess {
    pid: libc::pid_t,
    stdin: Option<File>,
    stdout: Option<File>,
    reaped: bool,
}

impl LinuxWorkerProcess {
    pub(super) fn id(&self) -> u32 {
        self.pid as u32
    }

    pub(super) fn stdin(&mut self) -> Option<File> {
        self.stdin.take()
    }

    pub(super) fn stdout(&mut self) -> Option<File> {
        self.stdout.take()
    }

    pub(super) fn try_wait(&mut self) -> io::Result<Option<std::process::ExitStatus>> {
        if self.reaped {
            return Ok(None);
        }
        loop {
            let mut status = 0;
            // SAFETY: `pid` is the direct child returned by clone3 and `status`
            // points to writable storage for waitpid's result.
            let result = unsafe { libc::waitpid(self.pid, &mut status, libc::WNOHANG) };
            if result == 0 {
                return Ok(None);
            }
            if result == self.pid {
                self.reaped = true;
                return Ok(Some(std::process::ExitStatus::from_raw(status)));
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        }
    }

    /// Test-only handle over a child planted by `spawn_cgroup_paused_child`:
    /// same direct-child waitpid ownership, without pipes.
    #[cfg(test)]
    pub(super) fn from_planted_child_pid_for_test(pid: libc::pid_t) -> Self {
        Self {
            pid,
            stdin: None,
            stdout: None,
            reaped: false,
        }
    }

    pub(super) fn kill(&mut self) -> io::Result<()> {
        if self.reaped {
            return Ok(());
        }
        // SAFETY: `pid` is owned by this handle and SIGKILL has no pointer arguments.
        if unsafe { libc::kill(self.pid, libc::SIGKILL) } == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ESRCH) {
            Ok(())
        } else {
            Err(error)
        }
    }
}

fn parse_single_id_mapping(contents: &str, expected_id: u32) -> bool {
    let fields = contents
        .split_whitespace()
        .filter_map(|field| field.parse::<u32>().ok())
        .collect::<Vec<_>>();
    fields.len() == 3
        && fields[0] == expected_id
        && fields[1] == expected_id
        && fields[2] == 1
        && contents.split_whitespace().count() == 3
}

fn namespace_link(process_id: Option<u32>, namespace: &str) -> Result<String, CgroupV2Error> {
    let path = match process_id {
        Some(pid) => format!("/proc/{pid}/ns/{namespace}"),
        None => format!("/proc/self/ns/{namespace}"),
    };
    let link = fs::read_link(path).map_err(|_| CgroupV2Error::IsolationVerificationFailed)?;
    let link = link.to_string_lossy();
    let expected_prefix = match namespace {
        "user" => "user:[",
        "mnt" => "mnt:[",
        "pid" => "pid:[",
        "net" => "net:[",
        _ => return Err(CgroupV2Error::IsolationVerificationFailed),
    };
    if link.starts_with(expected_prefix) && link.ends_with(']') {
        Ok(link.into_owned())
    } else {
        Err(CgroupV2Error::IsolationVerificationFailed)
    }
}

fn isolation_probe_enabled() -> bool {
    std::env::var_os("MODUS_WORKER_ENFORCEMENT_PROBE").is_some()
}

fn isolation_failure(reason: String) -> CgroupV2Error {
    if isolation_probe_enabled() {
        eprintln!("isolation verification failure: {reason}");
    }
    CgroupV2Error::IsolationVerificationFailed
}

pub(super) fn verify_worker_isolation_at_birth(process_id: u32) -> Result<(), CgroupV2Error> {
    for namespace in ["user", "mnt", "pid", "net"] {
        let host = namespace_link(None, namespace)
            .map_err(|_| isolation_failure(format!("host namespace read failed: {namespace}")))?;
        let worker = namespace_link(Some(process_id), namespace).map_err(|_| {
            isolation_failure(format!(
                "worker namespace read failed: {namespace} pid={process_id}"
            ))
        })?;
        if host == worker {
            return Err(isolation_failure(format!(
                "namespace unchanged: {namespace} expected!=host actual={worker}"
            )));
        }
    }
    let route_path = format!("/proc/{process_id}/net/route");
    let routes = fs::read_to_string(&route_path)
        .map_err(|error| isolation_failure(format!("net route read failed: {error}")))?;
    if routes.lines().nth(1).is_some() {
        return Err(isolation_failure(format!(
            "network routes present: expected=none actual={routes:?}"
        )));
    }
    let dev_path = format!("/proc/{process_id}/net/dev");
    let interfaces = fs::read_to_string(&dev_path)
        .map_err(|error| isolation_failure(format!("net dev read failed: {error}")))?;
    let non_loopback = interfaces
        .lines()
        .skip(2)
        .filter_map(|line| line.split(':').next().map(str::trim))
        .filter(|name| *name != "lo")
        .collect::<Vec<_>>();
    if !non_loopback.is_empty() {
        return Err(isolation_failure(format!(
            "non-loopback interfaces present: expected=[] actual={non_loopback:?} net_dev={interfaces:?}"
        )));
    }
    Ok(())
}

pub(super) fn verify_worker_identity_after_handshake(process_id: u32) -> Result<(), CgroupV2Error> {
    let identity = current_host_worker_identity()
        .map_err(|error| isolation_failure(format!("host identity unavailable: {error}")))?;
    let uid_path = format!("/proc/{process_id}/uid_map");
    let uid_map = fs::read_to_string(&uid_path)
        .map_err(|error| isolation_failure(format!("uid_map read failed: {error}")))?;
    let gid_path = format!("/proc/{process_id}/gid_map");
    let gid_map = fs::read_to_string(&gid_path)
        .map_err(|error| isolation_failure(format!("gid_map read failed: {error}")))?;
    if !parse_single_id_mapping(&uid_map, identity.uid) {
        return Err(isolation_failure(format!(
            "uid_map mismatch: expected single identity {} count 1 actual={uid_map:?}",
            identity.uid
        )));
    }
    if !parse_single_id_mapping(&gid_map, identity.gid) {
        return Err(isolation_failure(format!(
            "gid_map mismatch: expected single identity {} count 1 actual={gid_map:?}",
            identity.gid
        )));
    }
    let status_path = format!("/proc/{process_id}/status");
    let status = fs::read_to_string(&status_path)
        .map_err(|error| isolation_failure(format!("status read failed: {error}")))?;
    let cap_line = status.lines().find(|line| line.starts_with("CapEff:\t"));
    let effective_caps = cap_line
        .and_then(|line| line.strip_prefix("CapEff:\t"))
        .and_then(|value| u64::from_str_radix(value.trim(), 16).ok())
        .ok_or_else(|| isolation_failure(format!("CapEff parse failed: line={cap_line:?}")))?;
    if effective_caps != 0 {
        return Err(isolation_failure(format!(
            "CapEff mismatch: expected=0x0 actual=0x{effective_caps:x}"
        )));
    }
    if isolation_probe_enabled() {
        eprintln!(
            "isolation verification evidence: pid={process_id} uid_map={uid_map:?} gid_map={gid_map:?} CapEff=0x{effective_caps:x}"
        );
    }
    Ok(())
}

/// Attempts a bare clone3 placement of an immediately-exiting child into the
/// worker cgroup, without namespaces or exec. This isolates fork-time pids
/// controller charging from every other mechanism: no seccomp filter exists in
/// this probe child, so an EAGAIN denial can only come from the cgroup pids
/// limit. Returns Ok(()) when placement succeeded and the child was reaped, or
/// the clone3 errno when the kernel denied the fork.
#[cfg(target_os = "linux")]
pub(super) fn probe_bare_cgroup_task_placement(group: &WorkerCgroupLease) -> io::Result<()> {
    let args = libc::clone_args {
        flags: CLONE_INTO_CGROUP,
        pidfd: 0,
        child_tid: 0,
        parent_tid: 0,
        exit_signal: libc::SIGCHLD as u64,
        stack: 0,
        stack_size: 0,
        tls: 0,
        set_tid: 0,
        set_tid_size: 0,
        cgroup: group.cgroup_fd() as u64,
    };
    // SAFETY: args follows the kernel clone_args ABI and remains alive for the
    // duration of the syscall. The child branch performs no allocation, no
    // locking and no destructor activity: it exits immediately via _exit.
    let result = unsafe {
        libc::syscall(
            libc::SYS_clone3,
            &args as *const libc::clone_args,
            std::mem::size_of::<libc::clone_args>(),
        )
    };
    if result == 0 {
        // SAFETY: _exit has no preconditions and terminates the probe child
        // without running atexit handlers or destructors.
        unsafe { libc::_exit(0) };
    }
    if result < 0 {
        return Err(io::Error::last_os_error());
    }
    let mut status: libc::c_int = 0;
    // SAFETY: status points to writable memory and pid is the child cloned
    // above; waitpid reaps exactly that child.
    let reaped = unsafe { libc::waitpid(result as libc::pid_t, &mut status, 0) };
    if reaped != result as libc::pid_t {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Spawns a bare paused child into the worker cgroup via clone3, without
/// namespaces, seccomp or exec. The child sleeps in pause() until killed and
/// exists so lifecycle tests can plant real descendants inside a cgroup and
/// prove tree termination and per-pid reaping. The caller owns reaping with
/// waitpid. Returns the child pid.
#[cfg(target_os = "linux")]
pub(super) fn spawn_cgroup_paused_child(group: &WorkerCgroupLease) -> io::Result<libc::pid_t> {
    let args = libc::clone_args {
        flags: CLONE_INTO_CGROUP,
        pidfd: 0,
        child_tid: 0,
        parent_tid: 0,
        exit_signal: libc::SIGCHLD as u64,
        stack: 0,
        stack_size: 0,
        tls: 0,
        set_tid: 0,
        set_tid_size: 0,
        cgroup: group.cgroup_fd() as u64,
    };
    // SAFETY: args follows the kernel clone_args ABI and remains alive for the
    // duration of the syscall. The child branch performs no allocation, no
    // locking and no destructor activity: it pauses until a signal arrives and
    // exits via _exit if pause ever returns.
    let result = unsafe {
        libc::syscall(
            libc::SYS_clone3,
            &args as *const libc::clone_args,
            std::mem::size_of::<libc::clone_args>(),
        )
    };
    if result == 0 {
        loop {
            // SAFETY: pause has no preconditions; it sleeps until a signal.
            unsafe { libc::pause() };
        }
    }
    if result < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(result as libc::pid_t)
}

/// Reaps a child planted by `spawn_cgroup_paused_child` and returns its raw
/// wait status. Fails if waitpid does not reap exactly that pid.
#[cfg(target_os = "linux")]
pub(super) fn reap_planted_child(pid: libc::pid_t) -> io::Result<libc::c_int> {
    let mut status: libc::c_int = 0;
    // SAFETY: status points to writable memory and pid is a live child of this
    // process planted by the spawner above.
    let reaped = unsafe { libc::waitpid(pid, &mut status, 0) };
    if reaped != pid {
        return Err(io::Error::last_os_error());
    }
    Ok(status)
}

pub(super) trait Clone3Invoker {
    fn clone3(&mut self, args: &libc::clone_args) -> io::Result<libc::pid_t>;
}

struct SystemClone3Invoker;

impl Clone3Invoker for SystemClone3Invoker {
    fn clone3(&mut self, args: &libc::clone_args) -> io::Result<libc::pid_t> {
        // SAFETY: args follows the kernel clone_args ABI and remains alive for
        // the duration of the syscall. The child immediately execs using only
        // prebuilt argv/envp and async-signal-safe syscalls.
        let result = unsafe {
            libc::syscall(
                libc::SYS_clone3,
                args as *const libc::clone_args,
                std::mem::size_of::<libc::clone_args>(),
            )
        };
        if result < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(result as libc::pid_t)
        }
    }
}

const PARENT_SYNC_GO: u8 = b'G';
const CHILD_SYNC_ACK: u8 = b'A';
const IDENTITY_SYNC_TIMEOUT_MS: i32 = 5_000;

fn open_child_pidfd(pid: libc::pid_t) -> io::Result<OwnedFd> {
    // SAFETY: pidfd_open uses scalar arguments and returns an owned descriptor.
    let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, pid, 0) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the kernel returned a new descriptor owned by this process.
    Ok(unsafe { OwnedFd::from_raw_fd(fd as RawFd) })
}

fn pidfd_send_child_signal(pidfd: &OwnedFd, signal: libc::c_int) -> io::Result<()> {
    // SAFETY: pidfd is owned by this process; null siginfo is valid for
    // pidfd_send_signal and the flags argument is zero.
    let result = unsafe {
        libc::syscall(
            libc::SYS_pidfd_send_signal,
            pidfd.as_raw_fd(),
            signal,
            std::ptr::null::<libc::siginfo_t>(),
            0,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn child_mapping_readback_matches(contents: &[u8], expected: &[u8]) -> bool {
    parse_id_mapping_triplet(contents).is_some()
        && parse_id_mapping_triplet(contents) == parse_id_mapping_triplet(expected)
}

fn write_file_once(path: &str, contents: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).open(path)?;
    let written = file.write(contents)?;
    if written == contents.len() {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::WriteZero,
            format!("partial single write to {path}"),
        ))
    }
}

fn write_child_proc_file(
    pid: libc::pid_t,
    pidfd: &OwnedFd,
    file_name: &str,
    contents: &[u8],
) -> io::Result<()> {
    // The child is an unreaped direct descendant blocked on the sync pipe, so
    // its numeric pid cannot be recycled. The pidfd is still consulted before
    // and after each write to bind the operation to that exact child.
    pidfd_send_child_signal(pidfd, 0)?;
    let path = format!("/proc/{pid}/{file_name}");
    write_file_once(&path, contents)
        .map_err(|error| io::Error::new(error.kind(), format!("write {path} failed: {error}")))?;
    pidfd_send_child_signal(pidfd, 0)?;
    let readback = fs::read(&path)
        .map_err(|error| io::Error::new(error.kind(), format!("read {path} failed: {error}")))?;
    let valid = if file_name == "setgroups" {
        readback
            .split(|byte| byte.is_ascii_whitespace())
            .any(|part| part == b"deny")
            && readback
                .split(|byte| byte.is_ascii_whitespace())
                .filter(|part| !part.is_empty())
                .count()
                == 1
    } else {
        child_mapping_readback_matches(&readback, contents)
    };
    if valid {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("child {file_name} readback mismatch"),
        ))
    }
}

fn write_child_identity_mappings(
    pid: libc::pid_t,
    pidfd: &OwnedFd,
    uid_map: &[u8],
    gid_map: &[u8],
) -> io::Result<()> {
    // Canonical runc/bubblewrap order: deny setgroups, then gid_map, then uid_map.
    // The mapping bytes are unchanged from the previous child-side policy; only
    // the writer moves to the parent, which is the identity-confining side.
    write_child_proc_file(pid, pidfd, "setgroups", b"deny")?;
    write_child_proc_file(pid, pidfd, "gid_map", gid_map)?;
    write_child_proc_file(pid, pidfd, "uid_map", uid_map)
}

fn child_sync_read_expected(fd: RawFd, expected: u8) -> bool {
    let mut byte = 0u8;
    loop {
        // SAFETY: byte is writable for one byte and fd is an open pipe descriptor.
        let read = unsafe { libc::read(fd, &mut byte as *mut u8 as *mut libc::c_void, 1) };
        if read == 1 {
            return byte == expected;
        }
        if read == 0 {
            return false;
        }
        // SAFETY: Linux thread-local errno is valid in this child thread.
        if unsafe { *libc::__errno_location() } != libc::EINTR {
            return false;
        }
    }
}

fn child_sync_write_byte(fd: RawFd, byte: u8) -> bool {
    loop {
        // SAFETY: byte lives for the syscall and fd is an open pipe descriptor.
        let written = unsafe { libc::write(fd, &byte as *const u8 as *const libc::c_void, 1) };
        if written == 1 {
            return true;
        }
        // SAFETY: Linux thread-local errno is valid in this child thread.
        if unsafe { *libc::__errno_location() } != libc::EINTR {
            return false;
        }
    }
}

fn write_sync_byte(fd: RawFd, byte: u8) -> io::Result<()> {
    loop {
        // SAFETY: byte lives for the syscall and fd is an open pipe descriptor.
        let written = unsafe { libc::write(fd, &byte as *const u8 as *const libc::c_void, 1) };
        if written == 1 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

fn read_sync_byte(fd: RawFd, expected: u8) -> io::Result<()> {
    let mut byte = 0u8;
    loop {
        // SAFETY: byte is writable for one byte and fd is an open pipe descriptor.
        let read = unsafe { libc::read(fd, &mut byte as *mut u8 as *mut libc::c_void, 1) };
        if read == 1 {
            return if byte == expected {
                Ok(())
            } else {
                Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "unexpected sync byte",
                ))
            };
        }
        if read == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "sync pipe closed",
            ));
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

fn read_sync_byte_timeout(fd: RawFd, expected: u8, timeout_ms: i32) -> io::Result<()> {
    let started = Instant::now();
    loop {
        let elapsed = started.elapsed().as_millis() as i32;
        let remaining = timeout_ms - elapsed;
        if remaining <= 0 {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "identity sync timed out",
            ));
        }
        let mut descriptor = libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: descriptor points to one valid pollfd for the duration of poll.
        let ready = unsafe { libc::poll(&mut descriptor, 1, remaining) };
        if ready == 0 {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "identity sync timed out",
            ));
        }
        if ready < 0 {
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
            continue;
        }
        if descriptor.revents & libc::POLLIN != 0 {
            return read_sync_byte(fd, expected);
        }
        if descriptor.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL) != 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "identity sync closed",
            ));
        }
    }
}

trait ParentIdentitySynchronizer {
    fn synchronize_child_identity(
        &mut self,
        pid: libc::pid_t,
        go_write: RawFd,
        ack_read: RawFd,
        uid_map: &[u8],
        gid_map: &[u8],
    ) -> io::Result<()>;
}

struct SystemParentIdentitySynchronizer;

impl ParentIdentitySynchronizer for SystemParentIdentitySynchronizer {
    fn synchronize_child_identity(
        &mut self,
        pid: libc::pid_t,
        go_write: RawFd,
        ack_read: RawFd,
        uid_map: &[u8],
        gid_map: &[u8],
    ) -> io::Result<()> {
        let pidfd = open_child_pidfd(pid)?;
        write_child_identity_mappings(pid, &pidfd, uid_map, gid_map)?;
        write_sync_byte(go_write, PARENT_SYNC_GO)?;
        read_sync_byte_timeout(ack_read, CHILD_SYNC_ACK, IDENTITY_SYNC_TIMEOUT_MS)
    }
}

fn terminate_uninitialized_child(pid: libc::pid_t) {
    if let Ok(pidfd) = open_child_pidfd(pid) {
        let _ = pidfd_send_child_signal(&pidfd, libc::SIGKILL);
    } else {
        // pidfd_open is expected on every supported Linux host. This fallback is
        // only best-effort cleanup after admission has already failed closed.
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }
    let deadline = Instant::now() + std::time::Duration::from_secs(1);
    loop {
        let mut status = 0;
        // SAFETY: pid is this process's direct child and status is writable.
        let result = unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG) };
        if result == pid
            || (result < 0 && io::Error::last_os_error().raw_os_error() == Some(libc::ECHILD))
        {
            return;
        }
        if result < 0 && io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
            return;
        }
        if Instant::now() >= deadline {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

// libc 0.2.186 types CLONE_INTO_CGROUP as c_int even though the kernel UAPI
// value exceeds 32 bits; using that constant truncates the flag to zero. Keep
// the kernel u64 value locally so clone3 receives the actual migration bit.
const CLONE_INTO_CGROUP: u64 = 0x2_0000_0000;

fn build_clone_args(cgroup_fd: RawFd) -> libc::clone_args {
    libc::clone_args {
        flags: CLONE_INTO_CGROUP
            | (libc::CLONE_NEWUSER as u64)
            | (libc::CLONE_NEWNS as u64)
            | (libc::CLONE_NEWPID as u64)
            | (libc::CLONE_NEWNET as u64),
        pidfd: 0,
        child_tid: 0,
        parent_tid: 0,
        exit_signal: libc::SIGCHLD as u64,
        stack: 0,
        stack_size: 0,
        tls: 0,
        set_tid: 0,
        set_tid_size: 0,
        cgroup: cgroup_fd as u64,
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct HostWorkerIdentity {
    uid: libc::uid_t,
    gid: libc::gid_t,
}

impl HostWorkerIdentity {
    fn from_ids(uids: [libc::uid_t; 3], gids: [libc::gid_t; 3]) -> Result<Self, io::Error> {
        if uids[0] == 0
            || gids[0] == 0
            || uids.iter().any(|uid| *uid != uids[0])
            || gids.iter().any(|gid| *gid != gids[0])
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Linux worker requires one non-root host UID and GID",
            ));
        }
        Ok(Self {
            uid: uids[0],
            gid: gids[0],
        })
    }
}

fn current_host_worker_identity() -> Result<HostWorkerIdentity, io::Error> {
    let mut real_uid: libc::uid_t = 0;
    let mut effective_uid: libc::uid_t = 0;
    let mut saved_uid: libc::uid_t = 0;
    // SAFETY: all output pointers refer to initialized writable stack storage.
    if unsafe {
        libc::syscall(
            libc::SYS_getresuid,
            &mut real_uid,
            &mut effective_uid,
            &mut saved_uid,
        )
    } < 0
    {
        return Err(io::Error::last_os_error());
    }
    let mut real_gid: libc::gid_t = 0;
    let mut effective_gid: libc::gid_t = 0;
    let mut saved_gid: libc::gid_t = 0;
    // SAFETY: all output pointers refer to initialized writable stack storage.
    if unsafe {
        libc::syscall(
            libc::SYS_getresgid,
            &mut real_gid,
            &mut effective_gid,
            &mut saved_gid,
        )
    } < 0
    {
        return Err(io::Error::last_os_error());
    }
    HostWorkerIdentity::from_ids(
        [real_uid, effective_uid, saved_uid],
        [real_gid, effective_gid, saved_gid],
    )
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PreExecSecurityFailure {
    DescriptorRestriction,
    NoNewPrivileges,
    IdentityRestriction,
    CapabilityDrop,
}

trait PreExecSecurityOperations {
    fn close_all_non_stdio_descriptors(&mut self) -> bool;
    fn clear_supplementary_groups(&mut self) -> bool;
    fn supplementary_groups_are_empty(&mut self) -> bool;
    fn setgroups_are_denied(&mut self) -> bool;
    fn gid_map_is_exact(&mut self, expected: &[u8]) -> bool;
    fn uid_map_is_exact(&mut self, expected: &[u8]) -> bool;
    fn set_file_descriptor_limit(&mut self) -> bool;
    fn file_descriptor_limit_is_exact(&mut self) -> bool;
    fn set_no_new_privileges(&mut self) -> bool;
    fn no_new_privileges_is_set(&mut self) -> bool;
    fn set_gid(&mut self, gid: libc::gid_t) -> bool;
    fn gid_is_exact(&mut self, gid: libc::gid_t) -> bool;
    fn set_uid(&mut self, uid: libc::uid_t) -> bool;
    fn uid_is_exact(&mut self, uid: libc::uid_t) -> bool;
    fn clear_ambient_capabilities(&mut self) -> bool;
    fn drop_all_capabilities(&mut self) -> bool;
    fn capabilities_are_empty(&mut self) -> bool;
}

fn write_stderr_diagnostic(enabled: bool, message: &[u8]) {
    if !enabled {
        return;
    }
    // SAFETY: STDERR_FILENO is inherited and survives close_range; partial
    // writes are acceptable for best-effort smoke diagnostics.
    unsafe {
        libc::write(
            libc::STDERR_FILENO,
            message.as_ptr() as *const libc::c_void,
            message.len(),
        )
    };
}

fn preexec_step(enabled: bool, step: &str) {
    write_stderr_diagnostic(enabled, b"preexec step: ");
    write_stderr_diagnostic(enabled, step.as_bytes());
    write_stderr_diagnostic(enabled, b"\n");
}

fn preexec_failure(enabled: bool, failure: PreExecSecurityFailure) {
    let failure = match failure {
        PreExecSecurityFailure::DescriptorRestriction => "descriptor-restriction",
        PreExecSecurityFailure::NoNewPrivileges => "no-new-privileges",
        PreExecSecurityFailure::IdentityRestriction => "identity-restriction",
        PreExecSecurityFailure::CapabilityDrop => "capability-drop",
    };
    write_stderr_diagnostic(enabled, b"preexec failure: ");
    write_stderr_diagnostic(enabled, failure.as_bytes());
    write_stderr_diagnostic(enabled, b"\n");
}

fn write_errno_diagnostic(enabled: bool, errno: i32) {
    if !enabled {
        return;
    }
    write_stderr_diagnostic(enabled, b"errno=");
    let mut digits = [0u8; 16];
    let mut value = errno as u32;
    let mut len = 0usize;
    if value == 0 {
        digits[0] = b'0';
        len = 1;
    } else {
        while value > 0 && len < digits.len() {
            digits[len] = b'0' + (value % 10) as u8;
            value /= 10;
            len += 1;
        }
        digits[..len].reverse();
    }
    write_stderr_diagnostic(enabled, &digits[..len]);
    write_stderr_diagnostic(enabled, b"\n");
}

fn last_errno() -> i32 {
    // SAFETY: Linux thread-local errno pointer is valid for the current thread.
    unsafe { *libc::__errno_location() }
}

fn diagnose_effective_capabilities(enabled: bool) {
    if !enabled {
        return;
    }
    let path = c"/proc/self/status";
    // SAFETY: static NUL-terminated proc path.
    let fd = unsafe { libc::open(path.as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC) };
    if fd < 0 {
        write_stderr_diagnostic(enabled, b"preexec diagnostic: CapEff unavailable\n");
        return;
    }
    let mut buffer = [0u8; 4096];
    // SAFETY: buffer is writable stack storage bounded to its length.
    let read = unsafe { libc::read(fd, buffer.as_mut_ptr() as *mut libc::c_void, buffer.len()) };
    unsafe { libc::close(fd) };
    if read <= 0 {
        write_stderr_diagnostic(enabled, b"preexec diagnostic: CapEff unavailable\n");
        return;
    }
    let needle = b"CapEff:\t";
    let len = read as usize;
    if let Some(pos) = buffer[..len]
        .windows(needle.len())
        .position(|w| w == needle)
    {
        let start = pos + needle.len();
        let end = buffer[start..len]
            .iter()
            .position(|b| *b == b'\n')
            .map(|n| start + n)
            .unwrap_or(len);
        write_stderr_diagnostic(enabled, b"preexec diagnostic: CapEff=");
        write_stderr_diagnostic(enabled, &buffer[start..end]);
        write_stderr_diagnostic(enabled, b"\n");
    }
}

fn verify_parent_written_identity(
    operations: &mut impl PreExecSecurityOperations,
    uid_map: &[u8],
    gid_map: &[u8],
    diagnostics: bool,
) -> Result<(), PreExecSecurityFailure> {
    preexec_step(diagnostics, "verify_setgroups_denied");
    if !operations.setgroups_are_denied() {
        return Err(PreExecSecurityFailure::IdentityRestriction);
    }
    preexec_step(diagnostics, "verify_gid_map");
    if !operations.gid_map_is_exact(gid_map) {
        return Err(PreExecSecurityFailure::IdentityRestriction);
    }
    preexec_step(diagnostics, "verify_uid_map");
    if !operations.uid_map_is_exact(uid_map) {
        return Err(PreExecSecurityFailure::IdentityRestriction);
    }
    Ok(())
}

fn apply_pre_exec_security(
    operations: &mut impl PreExecSecurityOperations,
    identity: HostWorkerIdentity,
    diagnostics: bool,
) -> Result<(), PreExecSecurityFailure> {
    // Invariant: the parent already wrote the exact same single-entry identity
    // mappings; only the writer moved from child to parent so confined Ubuntu
    // user-namespace mediation cannot reject the child self-write.
    if identity.uid == 0 || identity.gid == 0 {
        return Err(PreExecSecurityFailure::IdentityRestriction);
    }
    preexec_step(diagnostics, "close_range");
    if !operations.close_all_non_stdio_descriptors() {
        return Err(PreExecSecurityFailure::DescriptorRestriction);
    }
    diagnose_effective_capabilities(diagnostics);
    // The mount namespace itself is still created atomically with the user
    // namespace. Ubuntu's restricted-userns AppArmor profile intentionally
    // denies capability-mediated mount operations inside that namespace, so
    // propagation pinning cannot be a fail-closed pre-exec requirement there.
    // No untrusted code runs before the worker installs its no-mount seccomp
    // profile, making post-clone mount operations unnecessary as well as
    // unavailable on the target platform.
    preexec_step(diagnostics, "rlimit_nofile");
    if !operations.set_file_descriptor_limit() || !operations.file_descriptor_limit_is_exact() {
        return Err(PreExecSecurityFailure::DescriptorRestriction);
    }
    preexec_step(diagnostics, "no_new_privileges");
    if !operations.set_no_new_privileges() || !operations.no_new_privileges_is_set() {
        return Err(PreExecSecurityFailure::NoNewPrivileges);
    }
    preexec_step(diagnostics, "setresgid");
    if !operations.set_gid(identity.gid) || !operations.gid_is_exact(identity.gid) {
        return Err(PreExecSecurityFailure::IdentityRestriction);
    }
    preexec_step(diagnostics, "setresuid");
    if !operations.set_uid(identity.uid) || !operations.uid_is_exact(identity.uid) {
        return Err(PreExecSecurityFailure::IdentityRestriction);
    }
    preexec_step(diagnostics, "drop_capabilities");
    if !operations.clear_ambient_capabilities()
        || !operations.drop_all_capabilities()
        || !operations.capabilities_are_empty()
    {
        return Err(PreExecSecurityFailure::CapabilityDrop);
    }
    if !operations.no_new_privileges_is_set() {
        return Err(PreExecSecurityFailure::NoNewPrivileges);
    }
    Ok(())
}

fn proc_file_text_is(path: &std::ffi::CStr, expected: &[u8]) -> bool {
    // SAFETY: path is a static NUL-terminated string and flags are scalar.
    let fd = unsafe { libc::open(path.as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC) };
    if fd < 0 {
        return false;
    }
    let mut actual = [0u8; 128];
    // SAFETY: actual is writable stack storage bounded to its length.
    let read = unsafe { libc::read(fd, actual.as_mut_ptr() as *mut libc::c_void, actual.len()) };
    // SAFETY: fd is owned by this function.
    let closed = unsafe { libc::close(fd) == 0 };
    if !closed || read < 0 {
        return false;
    }
    let actual = &actual[..read as usize];
    let actual = actual
        .split(|byte| byte.is_ascii_whitespace())
        .find(|part| !part.is_empty())
        .unwrap_or(&[]);
    actual == expected
}

fn parse_id_mapping_triplet(contents: &[u8]) -> Option<[u32; 3]> {
    let contents = std::str::from_utf8(contents).ok()?;
    let fields = contents.split_whitespace().collect::<Vec<_>>();
    if fields.len() != 3 {
        return None;
    }
    let mut parsed = [0u32; 3];
    for (index, field) in fields.iter().enumerate() {
        parsed[index] = field.parse().ok()?;
    }
    Some(parsed)
}

fn proc_file_is_exact(path: &std::ffi::CStr, expected: &[u8]) -> bool {
    // The kernel formats id mapping readbacks with aligned whitespace rather
    // than preserving the exact bytes accepted on write; compare the exact
    // numeric triplet and reject any additional or missing field.
    let expected = parse_id_mapping_triplet(expected);
    if expected.is_none() {
        return false;
    }
    // SAFETY: path is a static NUL-terminated string and flags are scalar.
    let fd = unsafe { libc::open(path.as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC) };
    if fd < 0 {
        return false;
    }
    let mut actual = [0u8; 128];
    // SAFETY: actual is writable stack storage bounded to its length.
    let read = unsafe { libc::read(fd, actual.as_mut_ptr() as *mut libc::c_void, actual.len()) };
    // SAFETY: fd is owned by this function.
    let closed = unsafe { libc::close(fd) == 0 };
    closed && read >= 0 && parse_id_mapping_triplet(&actual[..read as usize]) == expected
}

struct SystemPreExecSecurityOperations;

#[repr(C)]
#[derive(Clone, Copy)]
struct CapabilityHeader {
    version: u32,
    pid: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct CapabilityData {
    effective: u32,
    permitted: u32,
    inheritable: u32,
}

impl PreExecSecurityOperations for SystemPreExecSecurityOperations {
    fn close_all_non_stdio_descriptors(&mut self) -> bool {
        // Linux close_range was added in 5.9. Failure is terminal; there is no
        // descriptor enumeration fallback that could race with host threads.
        // SAFETY: this closes the child's private descriptor table from fd 3 onward.
        unsafe { libc::syscall(libc::SYS_close_range, 3u32, u32::MAX, 0u32) == 0 }
    }

    fn clear_supplementary_groups(&mut self) -> bool {
        // SAFETY: setgroups with length zero ignores the list pointer and drops all supplementary groups.
        unsafe { libc::syscall(libc::SYS_setgroups, 0usize, std::ptr::null::<libc::gid_t>()) == 0 }
    }

    fn supplementary_groups_are_empty(&mut self) -> bool {
        // SAFETY: a zero-sized query only reports the number of supplementary groups.
        unsafe {
            libc::syscall(
                libc::SYS_getgroups,
                0i32,
                std::ptr::null_mut::<libc::gid_t>(),
            ) == 0
        }
    }

    fn setgroups_are_denied(&mut self) -> bool {
        proc_file_text_is(c"/proc/self/setgroups", b"deny")
    }

    fn gid_map_is_exact(&mut self, expected: &[u8]) -> bool {
        proc_file_is_exact(c"/proc/self/gid_map", expected)
    }

    fn uid_map_is_exact(&mut self, expected: &[u8]) -> bool {
        proc_file_is_exact(c"/proc/self/uid_map", expected)
    }

    fn set_file_descriptor_limit(&mut self) -> bool {
        let limit = libc::rlimit64 {
            rlim_cur: WORKER_FILE_DESCRIPTOR_LIMIT,
            rlim_max: WORKER_FILE_DESCRIPTOR_LIMIT,
        };
        // SAFETY: limit points to a valid rlimit64 for the duration of the syscall.
        unsafe {
            libc::syscall(
                libc::SYS_prlimit64,
                0 as libc::pid_t,
                libc::RLIMIT_NOFILE as libc::c_int,
                &limit as *const libc::rlimit64,
                std::ptr::null_mut::<libc::rlimit64>(),
            ) == 0
        }
    }

    fn file_descriptor_limit_is_exact(&mut self) -> bool {
        let mut actual = libc::rlimit64 {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: actual points to writable rlimit64 storage for the duration of the syscall.
        let applied = unsafe {
            libc::syscall(
                libc::SYS_prlimit64,
                0 as libc::pid_t,
                libc::RLIMIT_NOFILE as libc::c_int,
                std::ptr::null::<libc::rlimit64>(),
                &mut actual as *mut libc::rlimit64,
            ) == 0
        };
        applied
            && actual.rlim_cur == WORKER_FILE_DESCRIPTOR_LIMIT
            && actual.rlim_max == WORKER_FILE_DESCRIPTOR_LIMIT
    }

    fn set_no_new_privileges(&mut self) -> bool {
        // SAFETY: prctl receives scalar arguments and operates on this child thread.
        unsafe {
            libc::syscall(
                libc::SYS_prctl,
                PR_SET_NO_NEW_PRIVS,
                1 as libc::c_ulong,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
            ) == 0
        }
    }

    fn no_new_privileges_is_set(&mut self) -> bool {
        // SAFETY: PR_GET_NO_NEW_PRIVS has no pointer arguments.
        unsafe {
            libc::syscall(
                libc::SYS_prctl,
                PR_GET_NO_NEW_PRIVS,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
            ) == 1
        }
    }

    fn set_gid(&mut self, gid: libc::gid_t) -> bool {
        // SAFETY: setresgid uses scalar IDs; raw syscall avoids post-fork libc coordination.
        unsafe {
            libc::syscall(
                libc::SYS_setresgid,
                gid as libc::c_ulong,
                gid as libc::c_ulong,
                gid as libc::c_ulong,
            ) == 0
        }
    }

    fn gid_is_exact(&mut self, expected: libc::gid_t) -> bool {
        let mut real_gid: libc::gid_t = 0;
        let mut effective_gid: libc::gid_t = 0;
        let mut saved_gid: libc::gid_t = 0;
        // SAFETY: all output pointers refer to initialized writable stack storage.
        unsafe {
            libc::syscall(
                libc::SYS_getresgid,
                &mut real_gid,
                &mut effective_gid,
                &mut saved_gid,
            ) == 0
                && [real_gid, effective_gid, saved_gid] == [expected; 3]
        }
    }

    fn set_uid(&mut self, uid: libc::uid_t) -> bool {
        // SAFETY: setresuid uses scalar IDs; raw syscall avoids post-fork libc coordination.
        unsafe {
            libc::syscall(
                libc::SYS_setresuid,
                uid as libc::c_ulong,
                uid as libc::c_ulong,
                uid as libc::c_ulong,
            ) == 0
        }
    }

    fn uid_is_exact(&mut self, expected: libc::uid_t) -> bool {
        let mut real_uid: libc::uid_t = 0;
        let mut effective_uid: libc::uid_t = 0;
        let mut saved_uid: libc::uid_t = 0;
        // SAFETY: all output pointers refer to initialized writable stack storage.
        unsafe {
            libc::syscall(
                libc::SYS_getresuid,
                &mut real_uid,
                &mut effective_uid,
                &mut saved_uid,
            ) == 0
                && [real_uid, effective_uid, saved_uid] == [expected; 3]
        }
    }

    fn clear_ambient_capabilities(&mut self) -> bool {
        // SAFETY: PR_CAP_AMBIENT_CLEAR_ALL is a scalar prctl operation on this child.
        unsafe {
            libc::syscall(
                libc::SYS_prctl,
                PR_CAP_AMBIENT,
                PR_CAP_AMBIENT_CLEAR_ALL,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
            ) == 0
        }
    }

    fn drop_all_capabilities(&mut self) -> bool {
        let header = CapabilityHeader {
            version: LINUX_CAPABILITY_VERSION_3,
            pid: 0,
        };
        let empty = [CapabilityData::default(); 2];
        // SAFETY: both structures match the Linux capability v3 syscall ABI.
        unsafe { libc::syscall(libc::SYS_capset, &header, empty.as_ptr()) == 0 }
    }

    fn capabilities_are_empty(&mut self) -> bool {
        let header = CapabilityHeader {
            version: LINUX_CAPABILITY_VERSION_3,
            pid: 0,
        };
        let mut capabilities = [CapabilityData::default(); 2];
        // SAFETY: header and output array match the Linux capability v3 syscall ABI.
        unsafe {
            libc::syscall(libc::SYS_capget, &header, capabilities.as_mut_ptr()) == 0
                && capabilities.iter().all(|capability| {
                    capability.effective == 0
                        && capability.permitted == 0
                        && capability.inheritable == 0
                })
        }
    }
}

fn warm_proc_file_syscalls_before_clone() {
    let path = c"/proc/self/status";
    // SAFETY: static NUL-terminated path; this parent-side warm-up resolves
    // libc open/read/close before clone3 so the child does not enter lazy
    // dynamic-linker resolution in its async-signal-sensitive pre-exec path.
    let fd = unsafe { libc::open(path.as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC) };
    if fd >= 0 {
        let mut byte = 0u8;
        // SAFETY: byte is writable and the length is bounded.
        unsafe { libc::read(fd, &mut byte as *mut u8 as *mut libc::c_void, 1) };
        // SAFETY: fd is owned by this warm-up.
        unsafe { libc::close(fd) };
    }
}

pub(super) fn launch_worker_in_cgroup(
    group: &WorkerCgroupLease,
    executable: &Path,
    challenge: &str,
) -> io::Result<LinuxWorkerProcess> {
    let identity = current_host_worker_identity()?;
    launch_worker_in_cgroup_with(
        group,
        executable,
        challenge,
        identity,
        &mut SystemClone3Invoker,
        &mut SystemParentIdentitySynchronizer,
        None,
    )
}

/// Test-only launch variant that injects the quota probe scenario explicitly
/// into this child's envp. Production launches go through
/// `launch_worker_in_cgroup`, which always passes `None`, so the probe variable
/// can never reach a production worker — including when the supervisor process
/// environment itself carries it. Unknown values are rejected fail-closed.
#[cfg(target_os = "linux")]
pub(super) fn launch_worker_in_cgroup_with_quota_probe(
    group: &WorkerCgroupLease,
    executable: &Path,
    challenge: &str,
    quota_probe_scenario: &str,
) -> io::Result<LinuxWorkerProcess> {
    if !matches!(quota_probe_scenario, "memory-exceed" | "memory-control") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "unknown quota probe scenario",
        ));
    }
    let identity = current_host_worker_identity()?;
    launch_worker_in_cgroup_with(
        group,
        executable,
        challenge,
        identity,
        &mut SystemClone3Invoker,
        &mut SystemParentIdentitySynchronizer,
        Some(quota_probe_scenario),
    )
}

/// Launch a worker that speaks the shared session protocol after bootstrap.
/// The marker is always added by this host-side launch path; the worker
/// environment remains otherwise minimal.
#[cfg(target_os = "linux")]
/// Counts every worker process created by clone3 in this host process, at the
/// exact point of creation — including processes whose later synchronization
/// or verification fails. Fixture evidence uses it to prove zero-spawn.
static SPAWNED_PROCESS_COUNT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub(super) fn spawned_process_count() -> u64 {
    SPAWNED_PROCESS_COUNT.load(std::sync::atomic::Ordering::Relaxed)
}

pub(super) fn launch_worker_in_cgroup_for_session(
    group: &WorkerCgroupLease,
    executable: &Path,
    challenge: &str,
    fuel_limit: u64,
    memory_limit_bytes: u64,
) -> io::Result<LinuxWorkerProcess> {
    let identity = current_host_worker_identity()?;
    launch_worker_in_cgroup_impl(
        group,
        executable,
        challenge,
        identity,
        &mut SystemClone3Invoker,
        &mut SystemParentIdentitySynchronizer,
        None,
        true,
        Some((fuel_limit, memory_limit_bytes)),
    )
}

fn launch_worker_in_cgroup_with(
    group: &WorkerCgroupLease,
    executable: &Path,
    challenge: &str,
    identity: HostWorkerIdentity,
    invoker: &mut impl Clone3Invoker,
    synchronizer: &mut impl ParentIdentitySynchronizer,
    quota_probe_scenario: Option<&str>,
) -> io::Result<LinuxWorkerProcess> {
    launch_worker_in_cgroup_impl(
        group,
        executable,
        challenge,
        identity,
        invoker,
        synchronizer,
        quota_probe_scenario,
        false,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
fn launch_worker_in_cgroup_impl(
    group: &WorkerCgroupLease,
    executable: &Path,
    challenge: &str,
    identity: HostWorkerIdentity,
    invoker: &mut impl Clone3Invoker,
    synchronizer: &mut impl ParentIdentitySynchronizer,
    quota_probe_scenario: Option<&str>,
    session_protocol: bool,
    session_limits: Option<(u64, u64)>,
) -> io::Result<LinuxWorkerProcess> {
    let executable = std::ffi::CString::new(executable.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid worker path"))?;
    let challenge = std::ffi::CString::new(format!("{WORKER_BOOTSTRAP_CHALLENGE_ENV}={challenge}"))
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid worker challenge"))?;
    let probe = if std::env::var_os("MODUS_WORKER_ENFORCEMENT_PROBE").is_some() {
        Some(std::ffi::CString::new("MODUS_WORKER_ENFORCEMENT_PROBE=1").unwrap())
    } else {
        None
    };
    let sec12_probe = if std::env::var_os("MODUS_WORKER_SEC12_PROBE").is_some() {
        Some(std::ffi::CString::new("MODUS_WORKER_SEC12_PROBE=1").unwrap())
    } else {
        None
    };
    let sec12_scenario = std::env::var("MODUS_WORKER_SEC12_SCENARIO")
        .ok()
        .filter(|scenario| {
            matches!(
                scenario.as_str(),
                "filesystem" | "socket" | "exec" | "mount"
            )
        })
        .map(|scenario| {
            std::ffi::CString::new(format!("MODUS_WORKER_SEC12_SCENARIO={scenario}")).unwrap()
        });
    let quota_probe = quota_probe_scenario.map(|scenario| {
        std::ffi::CString::new(format!("MODUS_WORKER_QUOTA_PROBE={scenario}")).unwrap()
    });
    let session_marker = session_protocol
        .then(|| std::ffi::CString::new("MODUS_WORKER_SESSION_PROTOCOL=1").unwrap());
    // Declared Wasm fuel/memory limits ride in the launch environment so the
    // enforcement configuration exists from process birth — before any byte
    // is transferred. The worker fail-closed cross-checks them against the
    // signed manifest values carried in the Execute payload.
    let session_limit_envs = session_limits.map(|(fuel, memory)| {
        [
            std::ffi::CString::new(format!("MODUS_WORKER_FUEL_LIMIT={fuel}")).unwrap(),
            std::ffi::CString::new(format!("MODUS_WORKER_MEMORY_LIMIT_BYTES={memory}")).unwrap(),
        ]
    });
    let argv = [executable.as_ptr(), std::ptr::null()];
    let mut envp_storage = vec![challenge.as_ptr()];
    if let Some(probe) = &probe {
        envp_storage.push(probe.as_ptr());
    }
    if let Some(sec12_probe) = &sec12_probe {
        envp_storage.push(sec12_probe.as_ptr());
    }
    if let Some(sec12_scenario) = &sec12_scenario {
        envp_storage.push(sec12_scenario.as_ptr());
    }
    if let Some(quota_probe) = &quota_probe {
        envp_storage.push(quota_probe.as_ptr());
    }
    if let Some(session_marker) = &session_marker {
        envp_storage.push(session_marker.as_ptr());
    }
    if let Some(envs) = &session_limit_envs {
        for env in envs {
            envp_storage.push(env.as_ptr());
        }
    }
    envp_storage.push(std::ptr::null());
    let envp = envp_storage.as_ptr();
    let stdin_pipe = create_pipe()?;
    let stdout_pipe = create_pipe()?;
    let parent_sync_pipe = create_pipe()?;
    let child_sync_pipe = create_pipe()?;
    let stdin_read = stdin_pipe[0].as_raw_fd();
    let stdin_write = stdin_pipe[1].as_raw_fd();
    let stdout_read = stdout_pipe[0].as_raw_fd();
    let stdout_write = stdout_pipe[1].as_raw_fd();
    let sync_child_read_fd = parent_sync_pipe[0].as_raw_fd();
    let sync_parent_write_fd = parent_sync_pipe[1].as_raw_fd();
    let sync_parent_read_fd = child_sync_pipe[0].as_raw_fd();
    let sync_child_write_fd = child_sync_pipe[1].as_raw_fd();
    let cgroup_fd = group.cgroup_fd();
    let descriptors = [
        stdin_read,
        stdin_write,
        stdout_read,
        stdout_write,
        sync_child_read_fd,
        sync_parent_write_fd,
        sync_parent_read_fd,
        sync_child_write_fd,
        cgroup_fd,
    ];
    if descriptors.iter().any(|fd| *fd <= libc::STDERR_FILENO) {
        return Err(io::Error::new(
            io::ErrorKind::Other,
            "standard descriptors must be open before worker launch",
        ));
    }
    let uid_map = format!("{0} {0} 1\n", identity.uid).into_bytes();
    let gid_map = format!("{0} {0} 1\n", identity.gid).into_bytes();
    let clone_args = build_clone_args(cgroup_fd);
    warm_proc_file_syscalls_before_clone();
    let pid = match invoker.clone3(&clone_args) {
        Ok(pid) => pid,
        Err(error) => {
            if probe.is_some() {
                eprintln!("clone3 failed: errno={:?}", error.raw_os_error());
            }
            return Err(error);
        }
    };
    if pid != 0 {
        // Parent branch: the process now exists even if a later synchronization
        // step fails, so zero-spawn evidence must count it at creation.
        SPAWNED_PROCESS_COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }
    if pid == 0 {
        // This branch runs in the child after clone3. Avoid allocation, locks,
        // and destructors; the pre-exec path uses only descriptor operations
        // and direct syscalls before execve.
        unsafe {
            exec_worker_child(
                stdin_read,
                stdout_write,
                sync_child_read_fd,
                sync_child_write_fd,
                identity,
                &uid_map,
                &gid_map,
                executable.as_ptr(),
                argv.as_ptr(),
                envp,
                probe.is_some(),
            )
        }
    }
    let [stdin_read, stdin_write] = stdin_pipe;
    let [stdout_read, stdout_write] = stdout_pipe;
    let [parent_sync_read, parent_sync_write] = parent_sync_pipe;
    let [child_sync_read, child_sync_write] = child_sync_pipe;
    drop(stdin_read);
    drop(stdout_write);
    drop(parent_sync_read);
    drop(child_sync_write);
    let sync_result = synchronizer.synchronize_child_identity(
        pid,
        sync_parent_write_fd,
        sync_parent_read_fd,
        &uid_map,
        &gid_map,
    );
    drop(parent_sync_write);
    drop(child_sync_read);
    if let Err(error) = sync_result {
        terminate_uninitialized_child(pid);
        return Err(error);
    }
    Ok(LinuxWorkerProcess {
        pid,
        stdin: Some(File::from(stdin_write)),
        stdout: Some(File::from(stdout_read)),
        reaped: false,
    })
}

fn create_pipe() -> io::Result<[OwnedFd; 2]> {
    let mut descriptors = [-1; 2];
    // SAFETY: descriptors points to two writable integers and pipe2 initializes them.
    if unsafe { libc::pipe2(descriptors.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: both descriptors were returned by pipe2 and are uniquely owned here.
    Ok(unsafe {
        [
            OwnedFd::from_raw_fd(descriptors[0]),
            OwnedFd::from_raw_fd(descriptors[1]),
        ]
    })
}

unsafe fn exec_worker_child(
    stdin_read: RawFd,
    stdout_write: RawFd,
    sync_read: RawFd,
    sync_write: RawFd,
    identity: HostWorkerIdentity,
    uid_map: &[u8],
    gid_map: &[u8],
    executable: *const libc::c_char,
    argv: *const *const libc::c_char,
    envp: *const *const libc::c_char,
    diagnostics: bool,
) -> ! {
    preexec_step(diagnostics, "wait_parent_identity");
    if !child_sync_read_expected(sync_read, PARENT_SYNC_GO) {
        write_stderr_diagnostic(diagnostics, b"preexec failure: identity-sync\n");
        unsafe { libc::_exit(PRE_EXEC_FAILURE_EXIT_CODE) };
    }
    let mut security = SystemPreExecSecurityOperations;
    if let Err(failure) =
        verify_parent_written_identity(&mut security, uid_map, gid_map, diagnostics)
    {
        let errno = last_errno();
        preexec_failure(diagnostics, failure);
        write_errno_diagnostic(diagnostics, errno);
        unsafe { libc::_exit(PRE_EXEC_FAILURE_EXIT_CODE) };
    }
    preexec_step(diagnostics, "ack_parent_identity");
    if !child_sync_write_byte(sync_write, CHILD_SYNC_ACK) {
        write_stderr_diagnostic(diagnostics, b"preexec failure: identity-sync\n");
        unsafe { libc::_exit(PRE_EXEC_FAILURE_EXIT_CODE) };
    }
    // SAFETY: these descriptors are open and their source values are above 2.
    if unsafe { libc::dup2(stdin_read, libc::STDIN_FILENO) } < 0 {
        write_stderr_diagnostic(diagnostics, b"preexec failure: dup2 stdin\n");
        unsafe { libc::_exit(PRE_EXEC_FAILURE_EXIT_CODE) };
    }
    // SAFETY: these descriptors are open and their source values are above 2.
    if unsafe { libc::dup2(stdout_write, libc::STDOUT_FILENO) } < 0 {
        write_stderr_diagnostic(diagnostics, b"preexec failure: dup2 stdout\n");
        unsafe { libc::_exit(PRE_EXEC_FAILURE_EXIT_CODE) };
    }
    if let Err(failure) = apply_pre_exec_security(&mut security, identity, diagnostics) {
        let errno = last_errno();
        preexec_failure(diagnostics, failure);
        write_errno_diagnostic(diagnostics, errno);
        // SAFETY: child setup failed; no Rust destructors may run after clone3.
        unsafe { libc::_exit(PRE_EXEC_FAILURE_EXIT_CODE) };
    }
    // SAFETY: argv/envp and C strings were fully built before clone3.
    unsafe { libc::execve(executable, argv, envp) };
    let errno = last_errno();
    write_stderr_diagnostic(diagnostics, b"execve failed\n");
    write_errno_diagnostic(diagnostics, errno);
    // SAFETY: execve only returns on failure; _exit avoids running inherited Rust state.
    unsafe { libc::_exit(EXEC_FAILURE_EXIT_CODE) }
}

pub(super) fn terminate_worker_and_cleanup<T: WorkerTerminator>(
    process: &mut T,
    group: &mut WorkerCgroupLease,
    deadline: Instant,
) -> Result<(), CgroupV2Error> {
    if group
        .process_id()
        .is_some_and(|process_id| process_id != process.process_id())
    {
        return Err(CgroupV2Error::IdentityMismatch);
    }
    group.kill_process_tree()?;
    process
        .terminate_and_reap(deadline)
        .map_err(|_| CgroupV2Error::CleanupFailed)?;
    group.cleanup()
}

fn terminate_child_and_reap(
    child: &mut LinuxWorkerProcess,
    deadline: Instant,
) -> Result<(), CgroupV2Error> {
    match child.try_wait() {
        Ok(Some(_)) => Ok(()),
        Ok(None) => {
            child.kill().map_err(|_| CgroupV2Error::CleanupFailed)?;
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => return Ok(()),
                    Ok(None) if Instant::now() < deadline => {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    }
                    Ok(None) | Err(_) => return Err(CgroupV2Error::CleanupFailed),
                }
            }
        }
        Err(_) => Err(CgroupV2Error::CleanupFailed),
    }
}

#[derive(Clone, Copy)]
struct CgroupLimits {
    memory_bytes: u64,
    cpu_quota_micros: u64,
    max_tasks: u64,
}

impl CgroupLimits {
    fn from_policy(policy: ResourcePolicy) -> Result<Self, CgroupV2Error> {
        if policy.max_helper_rss_bytes == 0
            || policy.max_total_helper_rss_bytes == 0
            || policy.max_helpers_per_application == 0
            || policy.max_helpers_per_plugin == 0
        {
            return Err(CgroupV2Error::InvalidPolicy);
        }
        let memory_bytes = policy
            .max_helper_rss_bytes
            .min(policy.max_total_helper_rss_bytes);
        let cpu_quota_micros = CPU_PERIOD_MICROS
            .checked_mul(u64::from(policy.cpu_basis_points_of_one_core))
            .ok_or(CgroupV2Error::InvalidPolicy)?
            / BASIS_POINTS_PER_CORE;
        let max_tasks = u64::from(policy.max_guest_child_processes)
            .checked_add(1)
            .ok_or(CgroupV2Error::InvalidPolicy)?;
        if memory_bytes == 0 || cpu_quota_micros == 0 || max_tasks == 0 {
            return Err(CgroupV2Error::InvalidPolicy);
        }
        Ok(Self {
            memory_bytes,
            cpu_quota_micros,
            max_tasks,
        })
    }
}

fn remove_empty_group(fs: &dyn CgroupV2Fs, path: &Path) -> Result<(), CgroupV2Error> {
    let processes = fs
        .read_text(&path.join("cgroup.procs"))
        .map_err(|_| CgroupV2Error::CleanupFailed)?;
    let events = fs
        .read_text(&path.join("cgroup.events"))
        .map_err(|_| CgroupV2Error::CleanupFailed)?;
    let task_count = fs
        .read_text(&path.join("pids.current"))
        .map_err(|_| CgroupV2Error::CleanupFailed)?;
    if !parse_pids(&processes).is_empty()
        || parse_populated(&events) != Some(false)
        || task_count.trim() != "0"
    {
        return Err(CgroupV2Error::CleanupFailed);
    }
    fs.remove_dir(path)
        .map_err(|_| CgroupV2Error::CleanupFailed)
}

fn parse_pids(contents: &str) -> Vec<u32> {
    contents
        .split_whitespace()
        .filter_map(|value| value.parse().ok())
        .collect()
}

fn parse_populated(contents: &str) -> Option<bool> {
    contents.lines().find_map(|line| {
        let (key, value) = line.split_once(' ')?;
        if key != "populated" {
            return None;
        }
        match value {
            "0" => Some(false),
            "1" => Some(true),
            _ => None,
        }
    })
}

fn tokens(contents: &str) -> HashSet<&str> {
    contents.split_whitespace().collect()
}

/// Owner identity embedded in a worker cgroup name: the owning host pid plus,
/// when the host could read its own `/proc/self/stat` at creation time, the
/// host process start-time in clock ticks. The start-time distinguishes a
/// live owner from an unrelated process that later reused the same pid;
/// legacy names without it fall back to the weaker pid-only check.
fn worker_owner_identity(path: &Path) -> Option<(u32, Option<u64>)> {
    let token = path
        .file_name()?
        .to_str()?
        .strip_prefix("modus-worker-")?
        .split_once('-')?
        .0;
    match token.split_once('s') {
        Some((pid, starttime)) => Some((pid.parse().ok()?, Some(starttime.parse().ok()?))),
        None => Some((token.parse().ok()?, None)),
    }
}

/// Parses the start-time (field 22) of a `/proc/<pid>/stat` line. The comm
/// field may contain spaces or parentheses, so parsing starts after the last
/// closing parenthesis, where the first token is the state field (field 3).
fn parse_proc_stat_starttime(contents: &str) -> Option<u64> {
    let after_comm = contents.rsplit_once(')')?.1;
    after_comm.split_whitespace().nth(19)?.parse().ok()
}

/// Classifies one `/proc/<pid>/stat` read. `Ok(None)` is reserved for
/// ENOENT — the process is genuinely gone. Content that exists but cannot
/// be parsed is a fail-closed error, never a dead-owner verdict: treating
/// malformed stat as death could remove the empty group of a lease whose
/// owner is in fact alive.
fn classify_stat_read(read: io::Result<String>) -> Result<Option<u64>, CgroupV2Error> {
    match read {
        Ok(contents) => match parse_proc_stat_starttime(&contents) {
            Some(starttime) => Ok(Some(starttime)),
            None => Err(CgroupV2Error::DelegationUnavailable),
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(CgroupV2Error::DelegationUnavailable),
    }
}

fn process_starttime(pid: u32) -> Result<Option<u64>, CgroupV2Error> {
    classify_stat_read(fs::read_to_string(
        Path::new("/proc").join(pid.to_string()).join("stat"),
    ))
}

fn host_process_starttime() -> Option<u64> {
    use std::sync::OnceLock;
    static STARTTIME: OnceLock<Option<u64>> = OnceLock::new();
    *STARTTIME.get_or_init(|| {
        fs::read_to_string("/proc/self/stat")
            .ok()
            .and_then(|contents| parse_proc_stat_starttime(&contents))
    })
}

/// The owner token for new worker cgroup names: pid plus the host start-time
/// when available, so abandoned-group recovery can reject pid reuse.
fn owner_token() -> String {
    match host_process_starttime() {
        Some(starttime) => format!("{}s{starttime}", std::process::id()),
        None => std::process::id().to_string(),
    }
}

fn process_is_alive(pid: u32) -> Result<bool, CgroupV2Error> {
    match fs::metadata(Path::new("/proc").join(pid.to_string())) {
        Ok(metadata) => Ok(metadata.is_dir()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(CgroupV2Error::DelegationUnavailable),
    }
}

/// Whether the owner recorded in a worker cgroup name is the same live host
/// process that created it. A group whose owner process is dead — or whose
/// pid was reused by an unrelated process with a different start-time — is
/// abandoned and eligible for recovery. An unreadable or malformed `/proc`
/// entry is a fail-closed error rather than a silent skip or a destructive
/// removal.
fn owner_is_live_host(pid: u32, starttime: Option<u64>) -> Result<bool, CgroupV2Error> {
    if !process_is_alive(pid)? {
        return Ok(false);
    }
    let Some(expected) = starttime else {
        return Ok(true);
    };
    match process_starttime(pid)? {
        Some(actual) => Ok(actual == expected),
        None => Ok(false),
    }
}

struct DiscoveredCurrentCgroup {
    delegated_root: PathBuf,
    current: Option<PathBuf>,
}

fn auto_provision_delegated_root(
    fs: &dyn CgroupV2Fs,
    delegated_root: &Path,
    current: Option<&Path>,
) -> Result<(), CgroupV2Error> {
    let root_processes = fs
        .read_text(&delegated_root.join("cgroup.procs"))
        .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
    let root_pids = parse_pids(&root_processes);
    if !root_pids.is_empty() || current == Some(delegated_root) {
        move_root_processes_to_seed(fs, delegated_root, &root_pids)?;
    }

    let subtree_control = delegated_root.join("cgroup.subtree_control");
    for controller in REQUIRED_CONTROLLERS {
        fs.write_text(&subtree_control, &format!("+{controller}"))
            .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
    }
    let enabled = fs
        .read_text(&subtree_control)
        .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
    let enabled = tokens(&enabled);
    if REQUIRED_CONTROLLERS
        .iter()
        .all(|controller| enabled.contains(controller))
    {
        Ok(())
    } else {
        Err(CgroupV2Error::DelegationUnavailable)
    }
}

// cgroup v2 rejects domain-controller distribution while any payload process
// remains directly in the delegated root, so the whole initial payload set must
// become leaf-local before controllers are enabled for worker children.
fn move_root_processes_to_seed(
    fs: &dyn CgroupV2Fs,
    delegated_root: &Path,
    root_pids: &[u32],
) -> Result<(), CgroupV2Error> {
    let seed = delegated_root.join("seed");
    match fs.create_dir(&seed) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err(CgroupV2Error::DelegationUnavailable),
    }

    let seed_processes = seed.join("cgroup.procs");
    for pid in root_pids {
        let placement = format!("{pid}\n");
        match fs.write_text(&seed_processes, &placement) {
            Ok(()) => {}
            Err(error) if error.raw_os_error() == Some(libc::ESRCH) => {}
            Err(_) => return Err(CgroupV2Error::DelegationUnavailable),
        }
    }

    let remaining = fs
        .read_text(&delegated_root.join("cgroup.procs"))
        .map_err(|_| CgroupV2Error::DelegationUnavailable)?;
    if parse_pids(&remaining).is_empty() {
        Ok(())
    } else {
        Err(CgroupV2Error::DelegationUnavailable)
    }
}

fn discover_current_cgroup() -> Result<DiscoveredCurrentCgroup, CgroupV2Error> {
    #[cfg(test)]
    if let Some(root) = std::env::var_os("MODUS_PLUGIN_TEST_CGROUP_ROOT") {
        let root = fs::canonicalize(root).map_err(|_| CgroupV2Error::DelegationUnavailable)?;
        if is_safe_absolute_path(&root) {
            return Ok(DiscoveredCurrentCgroup {
                delegated_root: root,
                current: None,
            });
        }
        return Err(CgroupV2Error::DelegationUnavailable);
    }
    let cgroup_contents = fs::read_to_string("/proc/self/cgroup")
        .map_err(|_| CgroupV2Error::UnifiedHierarchyUnavailable)?;
    let cgroup_path = cgroup_contents
        .lines()
        .find_map(|line| line.strip_prefix("0::"))
        .ok_or(CgroupV2Error::UnifiedHierarchyUnavailable)?;
    let cgroup_path = Path::new(cgroup_path);
    if !is_safe_absolute_path(cgroup_path) {
        return Err(CgroupV2Error::UnifiedHierarchyUnavailable);
    }

    let mountinfo = fs::read_to_string("/proc/self/mountinfo")
        .map_err(|_| CgroupV2Error::UnifiedHierarchyUnavailable)?;
    let (mount_point, candidate) = map_current_cgroup_to_mount(cgroup_path, &mountinfo)?;
    let mount =
        fs::canonicalize(mount_point).map_err(|_| CgroupV2Error::UnifiedHierarchyUnavailable)?;
    let delegated =
        fs::canonicalize(&candidate).map_err(|_| CgroupV2Error::DelegationUnavailable)?;
    if !delegated.starts_with(&mount) {
        return Err(CgroupV2Error::UnifiedHierarchyUnavailable);
    }
    let delegated_root = find_writable_delegated_root(&delegated, &mount)
        .ok_or(CgroupV2Error::DelegationUnavailable)?;
    Ok(DiscoveredCurrentCgroup {
        delegated_root,
        current: Some(delegated),
    })
}

fn path_is_writable(path: &Path) -> bool {
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: path is a valid NUL-terminated string for the duration of the call.
    unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
}

fn find_writable_delegated_root(current: &Path, mount: &Path) -> Option<PathBuf> {
    if let Some(unit) = nearest_systemd_unit(current, mount) {
        return is_writable_delegated_unit(&unit).then_some(unit);
    }

    // Foreign/container cgroup trees may have no systemd unit boundary. Only in
    // that case do we fall back to the historical writability heuristic.
    let mut candidate = current.parent();
    while let Some(path) = candidate {
        let procs = path.join("cgroup.procs");
        if path_is_writable(path) && path_is_writable(&procs) {
            return Some(path.to_path_buf());
        }
        if path == mount {
            break;
        }
        candidate = path.parent();
    }

    if path_is_writable(current) && path_is_writable(&current.join("cgroup.procs")) {
        return Some(current.to_path_buf());
    }
    None
}

fn nearest_systemd_unit(current: &Path, mount: &Path) -> Option<PathBuf> {
    let mut candidate = Some(current);
    while let Some(path) = candidate {
        if is_systemd_unit_cgroup_name(path) {
            return Some(path.to_path_buf());
        }
        if path == mount {
            break;
        }
        candidate = path.parent();
    }
    None
}

fn is_writable_delegated_unit(path: &Path) -> bool {
    if !path_is_writable(path)
        || !path_is_writable(&path.join("cgroup.procs"))
        || !path_is_writable(&path.join("cgroup.subtree_control"))
    {
        return false;
    }

    // systemd's system manager writes trusted/user delegate xattrs, but the
    // user manager does not. An absent xattr is therefore inconclusive for
    // user-owned transient scopes; a present malformed/false value is not.
    match systemd_delegation_xattr(path) {
        Some(delegated) => delegated,
        None => true,
    }
}

fn is_systemd_unit_cgroup_name(path: &Path) -> bool {
    path.file_name()
        .map(|name| {
            let name = name.to_string_lossy();
            name.ends_with(".scope") || name.ends_with(".service")
        })
        .unwrap_or(false)
}

fn systemd_delegation_xattr(path: &Path) -> Option<bool> {
    let path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let name = c"user.delegate";
    let mut value = [0_u8; 16];
    // SAFETY: both pointers are valid for the duration of the call and the
    // output buffer has exactly the length passed to getxattr.
    let read = unsafe {
        libc::getxattr(
            path.as_ptr(),
            name.as_ptr(),
            value.as_mut_ptr().cast(),
            value.len(),
        )
    };
    if read == 0 {
        return Some(false);
    }
    if read < 0 {
        let error = std::io::Error::last_os_error();
        return (error.raw_os_error() == Some(libc::ERANGE)).then_some(false);
    }
    let len = usize::try_from(read).ok()?.min(value.len());
    Some(systemd_delegate_value_is_true(&value[..len]))
}

fn systemd_delegate_value_is_true(value: &[u8]) -> bool {
    value
        .iter()
        .copied()
        .filter(|byte| !byte.is_ascii_whitespace() && *byte != 0)
        .eq([b'1'])
}

fn map_current_cgroup_to_mount(
    cgroup_path: &Path,
    mountinfo: &str,
) -> Result<(PathBuf, PathBuf), CgroupV2Error> {
    if !is_safe_absolute_path(cgroup_path) {
        return Err(CgroupV2Error::UnifiedHierarchyUnavailable);
    }
    let expected_mount = Path::new("/sys/fs/cgroup");
    for line in mountinfo.lines() {
        let Some((mount, filesystem)) = line.split_once(" - ") else {
            continue;
        };
        if filesystem.split_whitespace().next() != Some("cgroup2") {
            continue;
        }
        let fields = mount.split_whitespace().collect::<Vec<_>>();
        if fields.len() < 5 {
            continue;
        }
        let Some(mount_root) = unescape_mount_path(fields[3]) else {
            continue;
        };
        let Some(mount_point) = unescape_mount_path(fields[4]) else {
            continue;
        };
        let mount_root = PathBuf::from(mount_root);
        let mount_point = PathBuf::from(mount_point);
        if mount_point != expected_mount
            || !is_safe_absolute_path(&mount_root)
            || !is_safe_absolute_path(&mount_point)
        {
            continue;
        }

        let relative = if cgroup_path == Path::new("/") {
            PathBuf::new()
        } else if mount_root == Path::new("/") {
            cgroup_path
                .strip_prefix("/")
                .map(Path::to_path_buf)
                .map_err(|_| CgroupV2Error::UnifiedHierarchyUnavailable)?
        } else {
            cgroup_path
                .strip_prefix(&mount_root)
                .map(Path::to_path_buf)
                .map_err(|_| CgroupV2Error::UnifiedHierarchyUnavailable)?
        };
        if !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        {
            return Err(CgroupV2Error::UnifiedHierarchyUnavailable);
        }
        return Ok((mount_point.clone(), mount_point.join(relative)));
    }
    Err(CgroupV2Error::UnifiedHierarchyUnavailable)
}

fn is_safe_absolute_path(path: &Path) -> bool {
    path.is_absolute()
        && path
            .components()
            .all(|component| matches!(component, Component::RootDir | Component::Normal(_)))
}

fn unescape_mount_path(value: &str) -> Option<String> {
    let mut result = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(character) = chars.next() {
        if character != '\\' {
            result.push(character);
            continue;
        }
        let escaped = chars.by_ref().take(3).collect::<String>();
        match escaped.as_str() {
            "040" => result.push(' '),
            "011" => result.push('\t'),
            "012" => result.push('\n'),
            "134" => result.push('\\'),
            _ => return None,
        }
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::{
        CLONE_INTO_CGROUP, CgroupV2Error, CgroupV2Fs, Clone3Invoker, HostWorkerIdentity,
        LinuxCgroupV2, ParentIdentitySynchronizer, PreExecSecurityFailure,
        PreExecSecurityOperations, WorkerCgroupIdentity, apply_pre_exec_security, build_clone_args,
        find_writable_delegated_root, launch_worker_in_cgroup_with, map_current_cgroup_to_mount,
        systemd_delegate_value_is_true, terminate_worker_and_cleanup,
        verify_parent_written_identity,
    };
    use crate::REQUIRED_POLICY;
    use std::collections::{HashMap, HashSet};
    use std::fs;
    use std::io;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    const ROOT: &str = "/fixture/delegated";

    #[test]
    fn clone3_args_request_atomic_cgroup_placement_and_sigchld() {
        let args = build_clone_args(73);

        assert_eq!(std::mem::size_of::<libc::clone_args>(), 88);
        assert_eq!(
            args.flags,
            CLONE_INTO_CGROUP
                | (libc::CLONE_NEWUSER as u64)
                | (libc::CLONE_NEWNS as u64)
                | (libc::CLONE_NEWPID as u64)
                | (libc::CLONE_NEWNET as u64)
        );
        assert_eq!(CLONE_INTO_CGROUP, 0x2_0000_0000);
        assert_eq!(args.flags & CLONE_INTO_CGROUP, CLONE_INTO_CGROUP);
        assert_eq!(args.cgroup, 73);
        assert_eq!(args.exit_signal, libc::SIGCHLD as u64);
        assert_eq!(args.pidfd, 0);
        assert_eq!(args.stack, 0);
        assert_eq!(args.stack_size, 0);
        assert_eq!(args.child_tid, 0);
        assert_eq!(args.parent_tid, 0);
        assert_eq!(args.tls, 0);
        assert_eq!(args.set_tid, 0);
        assert_eq!(args.set_tid_size, 0);
    }

    #[test]
    fn child_applies_pre_exec_security_policy_before_execve() {
        let source = include_str!("linux_cgroup.rs");
        let child_start = source
            .find("unsafe fn exec_worker_child")
            .expect("child launch function must exist");
        let child = &source[child_start..];
        let policy_position = child
            .find("apply_pre_exec_security")
            .expect("child must apply the pre-exec security policy");
        let exec_position = child
            .find("libc::execve")
            .expect("child must execute only after policy setup");

        assert!(policy_position < exec_position);
    }

    #[test]
    fn child_identity_sync_is_two_way_before_security_controls() {
        let source = include_str!("linux_cgroup.rs");
        let child_start = source
            .find("unsafe fn exec_worker_child")
            .expect("child launch function must exist");
        let child = &source[child_start..];
        let wait_position = child
            .find("wait_parent_identity")
            .expect("child must wait for parent identity writes");
        let verify_position = child
            .find("verify_parent_written_identity")
            .expect("child must verify parent-written identity");
        let ack_position = child
            .find("ack_parent_identity")
            .expect("child must acknowledge verified identity");
        let security_position = child
            .find("apply_pre_exec_security")
            .expect("child must apply post-sync security controls");
        let exec_position = child
            .find("libc::execve")
            .expect("child must execute only after policy setup");

        assert!(wait_position < verify_position);
        assert!(verify_position < ack_position);
        assert!(ack_position < security_position);
        assert!(security_position < exec_position);
    }

    #[test]
    fn mount_isolation_is_atomic_and_pre_exec_needs_no_mount_syscall() {
        let args = build_clone_args(73);
        assert_ne!(args.flags & (libc::CLONE_NEWNS as u64), 0);

        let source = include_str!("linux_cgroup.rs");
        let apply_start = source
            .find("fn apply_pre_exec_security")
            .expect("pre-exec security policy must exist");
        let apply_end = source[apply_start..]
            .find("fn proc_file_text_is")
            .map(|offset| apply_start + offset)
            .expect("pre-exec security policy must be bounded");
        let apply = &source[apply_start..apply_end];
        assert!(!apply.contains("SYS_mount"));
        assert!(!apply.contains("SYS_unshare"));
        assert!(apply.contains("no-mount seccomp"));
    }

    #[test]
    fn parent_writes_identity_mappings_in_canonical_order_with_pidfd() {
        let source = include_str!("linux_cgroup.rs");
        let function_start = source
            .find("fn write_child_identity_mappings")
            .expect("parent identity writer must exist");
        let function = &source[function_start..];
        let setgroups = function
            .find("\"setgroups\"")
            .expect("setgroups deny must be written");
        let gid_map = function
            .find("\"gid_map\"")
            .expect("gid map must be written");
        let uid_map = function
            .find("\"uid_map\"")
            .expect("uid map must be written");

        assert!(setgroups < gid_map);
        assert!(gid_map < uid_map);
        assert!(source.contains("open_child_pidfd(pid)?"));
        assert!(source.contains("read_sync_byte_timeout"));
        assert!(source.contains("terminate_uninitialized_child(pid)"));
    }

    #[test]
    fn child_requires_close_range_for_all_descriptors_above_stdio() {
        let source = include_str!("linux_cgroup.rs");
        let implementation = source
            .find("impl PreExecSecurityOperations for SystemPreExecSecurityOperations")
            .expect("system descriptor policy must exist");
        let start = source[implementation..]
            .find("fn close_all_non_stdio_descriptors")
            .map(|offset| implementation + offset)
            .expect("descriptor policy must exist");
        let end = source[start..]
            .find("fn set_no_new_privileges")
            .map(|offset| start + offset)
            .expect("descriptor policy must be bounded");
        let close_policy = &source[start..end];

        assert!(close_policy.contains("SYS_close_range"));
        assert!(close_policy.contains("3u32"));
        assert!(close_policy.contains("u32::MAX"));
        assert!(!close_policy.contains("fcntl"));
    }

    #[derive(Default)]
    struct FakePreExecSecurityOperations {
        calls: Vec<&'static str>,
        fail_at: Option<(&'static str, usize)>,
    }

    impl FakePreExecSecurityOperations {
        fn call(&mut self, name: &'static str) -> bool {
            self.calls.push(name);
            let occurrence = self.calls.iter().filter(|call| **call == name).count();
            self.fail_at != Some((name, occurrence))
        }
    }

    impl PreExecSecurityOperations for FakePreExecSecurityOperations {
        fn close_all_non_stdio_descriptors(&mut self) -> bool {
            self.call("close_fds")
        }

        fn clear_supplementary_groups(&mut self) -> bool {
            self.call("clear_groups")
        }

        fn supplementary_groups_are_empty(&mut self) -> bool {
            self.call("read_groups")
        }

        fn setgroups_are_denied(&mut self) -> bool {
            self.call("read_setgroups")
        }

        fn gid_map_is_exact(&mut self, _expected: &[u8]) -> bool {
            self.call("read_gid_map")
        }

        fn uid_map_is_exact(&mut self, _expected: &[u8]) -> bool {
            self.call("read_uid_map")
        }

        fn set_file_descriptor_limit(&mut self) -> bool {
            self.call("set_fd_limit")
        }

        fn file_descriptor_limit_is_exact(&mut self) -> bool {
            self.call("read_fd_limit")
        }

        fn set_no_new_privileges(&mut self) -> bool {
            self.call("set_no_new_privileges")
        }

        fn no_new_privileges_is_set(&mut self) -> bool {
            self.call("read_no_new_privileges")
        }

        fn set_gid(&mut self, _gid: libc::gid_t) -> bool {
            self.call("set_gid")
        }

        fn gid_is_exact(&mut self, _gid: libc::gid_t) -> bool {
            self.call("read_gid")
        }

        fn set_uid(&mut self, _uid: libc::uid_t) -> bool {
            self.call("set_uid")
        }

        fn uid_is_exact(&mut self, _uid: libc::uid_t) -> bool {
            self.call("read_uid")
        }

        fn clear_ambient_capabilities(&mut self) -> bool {
            self.call("clear_ambient_capabilities")
        }

        fn drop_all_capabilities(&mut self) -> bool {
            self.call("drop_capabilities")
        }

        fn capabilities_are_empty(&mut self) -> bool {
            self.call("read_capabilities")
        }
    }

    fn host_identity() -> HostWorkerIdentity {
        HostWorkerIdentity {
            uid: 1_000,
            gid: 1_000,
        }
    }

    fn test_uid_map() -> &'static [u8] {
        b"1000 1000 1\n"
    }

    fn test_gid_map() -> &'static [u8] {
        b"1000 1000 1\n"
    }

    #[test]
    fn pre_exec_security_applies_host_identity_and_confirms_no_privileges() {
        let mut operations = FakePreExecSecurityOperations::default();

        assert_eq!(
            apply_pre_exec_security(&mut operations, host_identity(), false),
            Ok(())
        );
        assert_eq!(
            operations.calls,
            [
                "close_fds",
                "set_fd_limit",
                "read_fd_limit",
                "set_no_new_privileges",
                "read_no_new_privileges",
                "set_gid",
                "read_gid",
                "set_uid",
                "read_uid",
                "clear_ambient_capabilities",
                "drop_capabilities",
                "read_capabilities",
                "read_no_new_privileges",
            ]
        );
    }

    #[test]
    fn parent_written_identity_is_verified_before_acknowledgement() {
        let mut operations = FakePreExecSecurityOperations::default();

        assert_eq!(
            verify_parent_written_identity(&mut operations, test_uid_map(), test_gid_map(), false,),
            Ok(())
        );
        assert_eq!(
            operations.calls,
            ["read_setgroups", "read_gid_map", "read_uid_map"]
        );

        for operation in ["read_setgroups", "read_gid_map", "read_uid_map"] {
            let mut operations = FakePreExecSecurityOperations {
                calls: Vec::new(),
                fail_at: Some((operation, 1)),
            };
            assert_eq!(
                verify_parent_written_identity(
                    &mut operations,
                    test_uid_map(),
                    test_gid_map(),
                    false,
                ),
                Err(PreExecSecurityFailure::IdentityRestriction)
            );
            assert_eq!(operations.calls.last(), Some(&operation));
        }
    }

    #[test]
    fn pre_exec_security_fails_closed_for_each_required_control() {
        for (operation, occurrence, expected_failure) in [
            (
                "close_fds",
                1,
                PreExecSecurityFailure::DescriptorRestriction,
            ),
            (
                "set_fd_limit",
                1,
                PreExecSecurityFailure::DescriptorRestriction,
            ),
            (
                "read_fd_limit",
                1,
                PreExecSecurityFailure::DescriptorRestriction,
            ),
            (
                "set_no_new_privileges",
                1,
                PreExecSecurityFailure::NoNewPrivileges,
            ),
            (
                "read_no_new_privileges",
                1,
                PreExecSecurityFailure::NoNewPrivileges,
            ),
            (
                "read_no_new_privileges",
                2,
                PreExecSecurityFailure::NoNewPrivileges,
            ),
            ("set_gid", 1, PreExecSecurityFailure::IdentityRestriction),
            ("read_gid", 1, PreExecSecurityFailure::IdentityRestriction),
            ("set_uid", 1, PreExecSecurityFailure::IdentityRestriction),
            ("read_uid", 1, PreExecSecurityFailure::IdentityRestriction),
            (
                "clear_ambient_capabilities",
                1,
                PreExecSecurityFailure::CapabilityDrop,
            ),
            (
                "drop_capabilities",
                1,
                PreExecSecurityFailure::CapabilityDrop,
            ),
            (
                "read_capabilities",
                1,
                PreExecSecurityFailure::CapabilityDrop,
            ),
        ] {
            let mut operations = FakePreExecSecurityOperations {
                calls: Vec::new(),
                fail_at: Some((operation, occurrence)),
            };
            assert_eq!(
                apply_pre_exec_security(&mut operations, host_identity(), false),
                Err(expected_failure),
                "must fail closed when {operation} occurrence {occurrence} fails"
            );
            assert_eq!(operations.calls.last(), Some(&operation));
        }
    }

    #[test]
    fn pre_exec_identity_rejects_root_or_mixed_host_ids() {
        assert!(HostWorkerIdentity::from_ids([0, 0, 0], [1_000; 3]).is_err());
        assert!(HostWorkerIdentity::from_ids([1_000; 3], [0, 0, 0]).is_err());
        assert!(HostWorkerIdentity::from_ids([1_000, 1_001, 1_000], [1_000; 3]).is_err());
        assert!(HostWorkerIdentity::from_ids([1_000; 3], [1_000, 1_001, 1_000]).is_err());
    }

    #[test]
    fn pre_exec_security_rejects_root_before_applying_controls() {
        let mut operations = FakePreExecSecurityOperations::default();

        assert_eq!(
            apply_pre_exec_security(
                &mut operations,
                HostWorkerIdentity { uid: 0, gid: 1_000 },
                false,
            ),
            Err(PreExecSecurityFailure::IdentityRestriction)
        );
        assert!(operations.calls.is_empty());
    }

    #[derive(Default)]
    struct FakeParentIdentitySynchronizer {
        calls: usize,
    }

    impl ParentIdentitySynchronizer for FakeParentIdentitySynchronizer {
        fn synchronize_child_identity(
            &mut self,
            _pid: libc::pid_t,
            _go_write: std::os::fd::RawFd,
            _ack_read: std::os::fd::RawFd,
            _uid_map: &[u8],
            _gid_map: &[u8],
        ) -> io::Result<()> {
            self.calls += 1;
            Ok(())
        }
    }

    struct FakeClone3 {
        calls: usize,
        result: Result<libc::pid_t, i32>,
        observed: Option<(u64, u64, u64)>,
        placement: Option<(Arc<FakeCgroupFs>, PathBuf)>,
    }

    impl Clone3Invoker for FakeClone3 {
        fn clone3(&mut self, args: &libc::clone_args) -> io::Result<libc::pid_t> {
            self.calls += 1;
            self.observed = Some((args.flags, args.cgroup, args.exit_signal));
            let pid = self.result.map_err(io::Error::from_raw_os_error)?;
            if pid > 0 {
                if let Some((fs, path)) = &self.placement {
                    fs.kernel_places_worker(path, pid as u32);
                }
            }
            Ok(pid)
        }
    }

    #[derive(Default)]
    struct FakeCgroupFs {
        files: Mutex<HashMap<PathBuf, String>>,
        directories: Mutex<HashSet<PathBuf>>,
        fail_writes: Mutex<HashSet<PathBuf>>,
        fail_removals: Mutex<HashSet<PathBuf>>,
        fail_create: Mutex<bool>,
        rewrite_after_write: Mutex<HashMap<PathBuf, String>>,
        cgroup_procs_write_attempts: AtomicUsize,
    }

    impl FakeCgroupFs {
        fn delegated() -> Arc<Self> {
            let fs = Arc::new(Self::default());
            let root = PathBuf::from(ROOT);
            fs.directories.lock().unwrap().insert(root.clone());
            fs.insert(&root.join("cgroup.controllers"), "cpu memory pids");
            fs.insert(&root.join("cgroup.subtree_control"), "cpu memory pids");
            fs.insert(&root.join("cgroup.procs"), "");
            fs
        }

        fn insert(&self, path: &Path, contents: &str) {
            self.files
                .lock()
                .unwrap()
                .insert(path.to_path_buf(), contents.to_owned());
        }

        fn contents(&self, path: &Path) -> String {
            self.files
                .lock()
                .unwrap()
                .get(path)
                .cloned()
                .unwrap_or_default()
        }

        fn deny_write(&self, path: &Path) {
            self.fail_writes.lock().unwrap().insert(path.to_path_buf());
        }

        fn deny_removal(&self, path: &Path) {
            self.fail_removals
                .lock()
                .unwrap()
                .insert(path.to_path_buf());
        }

        fn deny_create(&self) {
            *self.fail_create.lock().unwrap() = true;
        }

        fn rewrite_after_write(&self, path: &Path, readback: &str) {
            self.rewrite_after_write
                .lock()
                .unwrap()
                .insert(path.to_path_buf(), readback.to_owned());
        }

        fn set_worker_empty(&self, group: &Path) {
            self.insert(&group.join("cgroup.procs"), "");
            self.insert(&group.join("cgroup.events"), "populated 0\n");
            self.insert(&group.join("pids.current"), "0\n");
        }

        fn kernel_places_worker(&self, group: &Path, pid: u32) {
            self.insert(&group.join("cgroup.procs"), &format!("{pid}\n"));
            self.insert(&group.join("cgroup.events"), "populated 1\n");
            self.insert(&group.join("pids.current"), "1\n");
        }
    }

    impl CgroupV2Fs for FakeCgroupFs {
        fn read_text(&self, path: &Path) -> io::Result<String> {
            self.files
                .lock()
                .unwrap()
                .get(path)
                .cloned()
                .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "fixture file missing"))
        }

        fn write_text(&self, path: &Path, contents: &str) -> io::Result<()> {
            let is_procs_write = path.file_name().is_some_and(|name| name == "cgroup.procs");
            if is_procs_write {
                self.cgroup_procs_write_attempts
                    .fetch_add(1, Ordering::SeqCst);
            }
            if self.fail_writes.lock().unwrap().contains(path) {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "fixture denied",
                ));
            }
            if is_procs_write {
                let mut files = self.files.lock().unwrap();
                for pid in contents.split_whitespace() {
                    for (file, text) in files.iter_mut() {
                        if !file.file_name().is_some_and(|name| name == "cgroup.procs") {
                            continue;
                        }
                        let remaining =
                            text.lines().filter(|line| *line != pid).collect::<Vec<_>>();
                        *text = if remaining.is_empty() {
                            String::new()
                        } else {
                            format!("{}\n", remaining.join("\n"))
                        };
                    }
                    let target = files.entry(path.to_path_buf()).or_default();
                    if !target.lines().any(|line| line == pid) {
                        target.push_str(pid);
                        target.push('\n');
                    }
                }
                return Ok(());
            }
            let readback = self
                .rewrite_after_write
                .lock()
                .unwrap()
                .get(path)
                .cloned()
                .unwrap_or_else(|| {
                    if path
                        .file_name()
                        .is_some_and(|name| name == "cgroup.subtree_control")
                    {
                        let mut enabled = self
                            .contents(path)
                            .split_whitespace()
                            .map(str::to_owned)
                            .collect::<Vec<_>>();
                        for operation in contents.split_whitespace() {
                            let controller = operation.trim_start_matches(['+', '-']);
                            if operation.starts_with('-') {
                                enabled.retain(|item| item != controller);
                            } else if !enabled.iter().any(|item| item == controller) {
                                enabled.push(controller.to_owned());
                            }
                        }
                        enabled.join(" ")
                    } else {
                        contents.to_owned()
                    }
                });
            self.insert(path, &readback);
            Ok(())
        }

        fn create_dir(&self, path: &Path) -> io::Result<()> {
            if *self.fail_create.lock().unwrap() {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "fixture denied",
                ));
            }
            if !self.directories.lock().unwrap().insert(path.to_path_buf()) {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "fixture exists",
                ));
            }
            let parent = path.parent().expect("fixture path has a parent");
            let controllers = self
                .read_text(&parent.join("cgroup.subtree_control"))
                .unwrap_or_default();
            self.insert(&path.join("cgroup.controllers"), &controllers);
            self.insert(&path.join("cgroup.subtree_control"), "");
            self.insert(&path.join("memory.max"), "max");
            self.insert(&path.join("cpu.max"), "max 100000");
            self.insert(&path.join("pids.max"), "max");
            self.insert(&path.join("pids.current"), "0\n");
            self.insert(&path.join("cgroup.kill"), "");
            self.insert(&path.join("cgroup.procs"), "");
            self.insert(&path.join("cgroup.events"), "populated 0\n");
            Ok(())
        }

        fn remove_dir(&self, path: &Path) -> io::Result<()> {
            if self.fail_removals.lock().unwrap().contains(path) {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "fixture denied",
                ));
            }
            self.directories.lock().unwrap().remove(path);
            self.files
                .lock()
                .unwrap()
                .retain(|file, _| !file.starts_with(path));
            Ok(())
        }

        fn child_directories(&self, path: &Path) -> io::Result<Vec<PathBuf>> {
            Ok(self
                .directories
                .lock()
                .unwrap()
                .iter()
                .filter(|child| child.parent() == Some(path))
                .cloned()
                .collect())
        }

        fn open_directory(&self, _path: &Path) -> io::Result<std::os::fd::OwnedFd> {
            use std::os::fd::{FromRawFd, IntoRawFd};

            let file = std::fs::File::open("/dev/null")?;
            // SAFETY: file owns the descriptor and is converted exactly once.
            Ok(unsafe { std::os::fd::OwnedFd::from_raw_fd(file.into_raw_fd()) })
        }
    }

    fn identity(generation: u64) -> WorkerCgroupIdentity {
        WorkerCgroupIdentity::new(
            "fixture/plugin",
            "fixture-session",
            "fixture-workspace",
            "fixture-run",
            generation,
        )
    }

    #[test]
    fn maps_only_the_current_unified_hierarchy_mount_without_path_escape() {
        let mountinfo =
            "29 23 0:26 /delegated/user.slice /sys/fs/cgroup rw,nosuid,nodev - cgroup2 cgroup rw";
        assert_eq!(
            map_current_cgroup_to_mount(Path::new("/"), mountinfo),
            Ok((
                PathBuf::from("/sys/fs/cgroup"),
                PathBuf::from("/sys/fs/cgroup"),
            )),
        );

        let host_path_mount = "29 23 0:26 / /sys/fs/cgroup rw,nosuid,nodev - cgroup2 cgroup rw";
        assert_eq!(
            map_current_cgroup_to_mount(Path::new("/user.slice/modus.service"), host_path_mount),
            Ok((
                PathBuf::from("/sys/fs/cgroup"),
                PathBuf::from("/sys/fs/cgroup/user.slice/modus.service"),
            )),
        );
        assert_eq!(
            map_current_cgroup_to_mount(Path::new("/other.slice/modus.service"), mountinfo,),
            Err(CgroupV2Error::UnifiedHierarchyUnavailable),
        );
        assert_eq!(
            map_current_cgroup_to_mount(Path::new("/../../tmp"), host_path_mount),
            Err(CgroupV2Error::UnifiedHierarchyUnavailable),
        );
        assert_eq!(
            map_current_cgroup_to_mount(Path::new("/"), "no cgroup2 mount"),
            Err(CgroupV2Error::UnifiedHierarchyUnavailable),
        );
    }

    fn adapter(fs: &Arc<FakeCgroupFs>) -> LinuxCgroupV2 {
        LinuxCgroupV2::with_delegated_root(PathBuf::from(ROOT), fs.clone())
    }

    #[test]
    fn systemd_delegate_xattr_accepts_encoding_noise_but_not_other_values() {
        assert!(systemd_delegate_value_is_true(b"1"));
        assert!(systemd_delegate_value_is_true(b"1\0"));
        assert!(systemd_delegate_value_is_true(b" 1\n"));
        assert!(!systemd_delegate_value_is_true(b"0"));
        assert!(!systemd_delegate_value_is_true(b"true"));
        assert!(!systemd_delegate_value_is_true(b""));
    }

    #[test]
    fn discovery_never_escapes_a_nondelegated_systemd_unit_to_a_writable_ancestor() {
        let root =
            std::env::temp_dir().join(format!("modus-cgroup-boundary-{}", std::process::id()));
        let mount = root.join("sys/fs/cgroup");
        let service = mount.join("user.slice/user-1000.slice/user@1000.service");
        let unit = service.join("app.slice/example.scope");
        fs::create_dir_all(&unit).unwrap();
        for directory in [&service, &unit] {
            fs::write(directory.join("cgroup.procs"), "").unwrap();
            fs::write(directory.join("cgroup.subtree_control"), "").unwrap();
        }

        assert_eq!(
            find_writable_delegated_root(&unit, &mount),
            Some(unit.clone())
        );

        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&unit, fs::Permissions::from_mode(0o555)).unwrap();
        fs::set_permissions(unit.join("cgroup.procs"), fs::Permissions::from_mode(0o444)).unwrap();
        fs::set_permissions(
            unit.join("cgroup.subtree_control"),
            fs::Permissions::from_mode(0o444),
        )
        .unwrap();

        assert_eq!(find_writable_delegated_root(&unit, &mount), None);
        assert_eq!(
            find_writable_delegated_root(&unit.join("seed"), &mount),
            None
        );

        fs::set_permissions(&unit, fs::Permissions::from_mode(0o755)).unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn auto_provisioning_moves_root_processes_and_enables_required_controllers() {
        let fs = FakeCgroupFs::delegated();
        let root = Path::new(ROOT);
        fs.insert(&root.join("cgroup.subtree_control"), "");
        fs.insert(&root.join("cgroup.procs"), "123\n124\n");

        super::auto_provision_delegated_root(fs.as_ref(), root, Some(root)).unwrap();

        assert_eq!(fs.contents(&root.join("cgroup.procs")), "");
        assert_eq!(
            fs.contents(&root.join("seed").join("cgroup.procs")),
            "123\n124\n"
        );
        assert_eq!(
            fs.contents(&root.join("cgroup.subtree_control")),
            "cpu memory pids"
        );
        adapter(&fs).require_delegated_controllers().unwrap();
    }

    #[test]
    fn auto_provisioning_fails_closed_when_readback_is_partial() {
        let fs = FakeCgroupFs::delegated();
        let root = Path::new(ROOT);
        fs.insert(&root.join("cgroup.subtree_control"), "");
        fs.rewrite_after_write(&root.join("cgroup.subtree_control"), "cpu memory");

        assert_eq!(
            super::auto_provision_delegated_root(fs.as_ref(), root, Some(root)),
            Err(CgroupV2Error::DelegationUnavailable)
        );
    }

    #[test]
    fn auto_provisioning_fails_closed_when_a_root_process_cannot_move() {
        let fs = FakeCgroupFs::delegated();
        let root = Path::new(ROOT);
        fs.insert(&root.join("cgroup.subtree_control"), "");
        fs.insert(&root.join("cgroup.procs"), "123\n");
        fs.deny_write(&root.join("seed").join("cgroup.procs"));

        assert_eq!(
            super::auto_provision_delegated_root(fs.as_ref(), root, Some(root)),
            Err(CgroupV2Error::DelegationUnavailable)
        );
    }

    #[test]
    fn mocked_clone3_receives_prepared_cgroup_and_no_unsafe_fallback_occurs() {
        let fs = FakeCgroupFs::delegated();
        let group = adapter(&fs)
            .prepare_worker(identity(14), REQUIRED_POLICY)
            .unwrap();
        let mut invoker = FakeClone3 {
            calls: 0,
            result: Err(libc::ENOSYS),
            observed: None,
            placement: None,
        };

        let result = launch_worker_in_cgroup_with(
            &group,
            Path::new("/bundled/modus-plugin-worker"),
            "synthetic-challenge",
            host_identity(),
            &mut invoker,
            &mut FakeParentIdentitySynchronizer::default(),
            None,
        );

        assert_eq!(result.err().unwrap().raw_os_error(), Some(libc::ENOSYS));
        assert_eq!(invoker.calls, 1);
        assert_eq!(
            invoker.observed,
            Some((
                CLONE_INTO_CGROUP
                    | (libc::CLONE_NEWUSER as u64)
                    | (libc::CLONE_NEWNS as u64)
                    | (libc::CLONE_NEWPID as u64)
                    | (libc::CLONE_NEWNET as u64),
                group.cgroup_fd() as u64,
                libc::SIGCHLD as u64
            ))
        );
        assert!(fs.contents(&group.path().join("cgroup.procs")).is_empty());
        assert_eq!(fs.cgroup_procs_write_attempts.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn mocked_atomic_creation_is_verified_as_already_in_the_prepared_cgroup() {
        let fs = FakeCgroupFs::delegated();
        let identity = identity(15);
        let mut group = adapter(&fs)
            .prepare_worker(identity.clone(), REQUIRED_POLICY)
            .unwrap();
        let mut invoker = FakeClone3 {
            calls: 0,
            result: Ok(5151),
            observed: None,
            placement: Some((fs.clone(), group.path().to_path_buf())),
        };
        let mut synchronizer = FakeParentIdentitySynchronizer::default();

        let mut process = launch_worker_in_cgroup_with(
            &group,
            Path::new("/bundled/modus-plugin-worker"),
            "synthetic-challenge",
            host_identity(),
            &mut invoker,
            &mut synchronizer,
            None,
        )
        .unwrap();
        group
            .verify_atomic_placement(&identity, process.id())
            .unwrap();

        assert_eq!(process.id(), 5151);
        assert_eq!(invoker.calls, 1);
        assert_eq!(synchronizer.calls, 1);
        assert_eq!(fs.contents(&group.path().join("cgroup.procs")), "5151\n");
        assert_eq!(fs.cgroup_procs_write_attempts.load(Ordering::SeqCst), 0);
        drop(process.stdin());
        drop(process.stdout());
        drop(process);
        fs.set_worker_empty(group.path());
        group.cleanup().unwrap();
    }

    #[test]
    fn prepares_controls_before_verifying_kernel_placed_worker() {
        let fs = FakeCgroupFs::delegated();
        let mut group = adapter(&fs)
            .prepare_worker(identity(9), REQUIRED_POLICY)
            .unwrap();

        assert_eq!(fs.contents(&group.path().join("memory.max")), "268435456");
        assert_eq!(fs.contents(&group.path().join("cpu.max")), "25000 100000");
        // pids.max counts tasks, including threads; this worker is single-threaded.
        assert_eq!(fs.contents(&group.path().join("pids.max")), "1");
        assert!(fs.contents(&group.path().join("cgroup.procs")).is_empty());

        fs.kernel_places_worker(group.path(), 4242);
        group.verify_atomic_placement(&identity(9), 4242).unwrap();
        assert_eq!(group.process_id(), Some(4242));
        assert_eq!(fs.contents(&group.path().join("cgroup.procs")), "4242\n");
        assert_eq!(
            fs.contents(&group.path().join("cgroup.events")),
            "populated 1\n"
        );
    }

    #[test]
    fn refuses_unavailable_controller_without_creating_a_worker_group() {
        let fs = FakeCgroupFs::delegated();
        fs.insert(&Path::new(ROOT).join("cgroup.controllers"), "cpu memory");
        let result = adapter(&fs).prepare_worker(identity(1), REQUIRED_POLICY);
        assert_eq!(result.err(), Some(CgroupV2Error::ControllerUnavailable));
        assert_eq!(fs.directories.lock().unwrap().len(), 1);
    }

    #[test]
    fn refuses_controllers_that_are_present_but_not_delegated_to_children() {
        let fs = FakeCgroupFs::delegated();
        fs.insert(
            &Path::new(ROOT).join("cgroup.subtree_control"),
            "cpu memory",
        );
        let result = adapter(&fs).prepare_worker(identity(1), REQUIRED_POLICY);
        assert_eq!(result.err(), Some(CgroupV2Error::ControllerUnavailable));
        assert_eq!(fs.directories.lock().unwrap().len(), 1);
    }

    #[test]
    fn refuses_unwritable_delegation_without_creating_a_worker_group() {
        let fs = FakeCgroupFs::delegated();
        fs.deny_create();
        assert_eq!(
            adapter(&fs)
                .prepare_worker(identity(1), REQUIRED_POLICY)
                .err(),
            Some(CgroupV2Error::DelegationUnavailable)
        );
        assert_eq!(fs.directories.lock().unwrap().len(), 1);
    }

    #[test]
    fn blocks_new_workers_when_a_prior_worker_group_was_not_removed() {
        let fs = FakeCgroupFs::delegated();
        let abandoned = Path::new(ROOT).join("modus-worker-4294967295-4-0");
        fs.directories.lock().unwrap().insert(abandoned);
        assert_eq!(
            adapter(&fs)
                .prepare_worker(identity(5), REQUIRED_POLICY)
                .err(),
            Some(CgroupV2Error::CleanupFailed)
        );
        assert_eq!(fs.directories.lock().unwrap().len(), 2);
    }

    #[test]
    fn removes_an_empty_worker_group_only_after_its_supervisor_is_gone() {
        let fs = FakeCgroupFs::delegated();
        let abandoned = Path::new(ROOT).join("modus-worker-4294967295-4-0");
        fs.create_dir(&abandoned).unwrap();
        fs.set_worker_empty(&abandoned);
        let group = adapter(&fs)
            .prepare_worker(identity(5), REQUIRED_POLICY)
            .unwrap();
        assert!(!fs.directories.lock().unwrap().contains(&abandoned));
        assert!(fs.directories.lock().unwrap().contains(group.path()));
    }

    #[test]
    fn owner_identity_parses_legacy_and_starttime_formats() {
        let legacy = Path::new(ROOT).join("modus-worker-1234-4-0");
        assert_eq!(super::worker_owner_identity(&legacy), Some((1234, None)));
        let stamped = Path::new(ROOT).join("modus-worker-1234s987654321-4-0");
        assert_eq!(
            super::worker_owner_identity(&stamped),
            Some((1234, Some(987654321)))
        );
        let garbage = Path::new(ROOT).join("modus-worker-pool-1-2");
        assert_eq!(super::worker_owner_identity(&garbage), None);
    }

    #[test]
    fn owner_starttime_distinguishes_the_real_host_from_a_pid_impostor() {
        // The live test process is its own real owner: pid plus its actual
        // start-time validates as live, while any different start-time — what
        // a pid-reusing process would present — is rejected as stale.
        let pid = std::process::id();
        let actual = super::process_starttime(pid)
            .expect("own stat readable")
            .expect("own starttime present");
        assert_eq!(super::owner_is_live_host(pid, Some(actual)), Ok(true));
        assert_eq!(
            super::owner_is_live_host(pid, Some(actual.wrapping_add(1))),
            Ok(false)
        );
        assert_eq!(super::owner_is_live_host(pid, None), Ok(true));
        assert_eq!(super::owner_is_live_host(u32::MAX, None), Ok(false));
    }

    #[test]
    fn malformed_proc_stat_is_fail_closed_error_not_dead_owner() {
        // parse failure -> Err, never Ok(None): a malformed stat must not be
        // classified as a dead owner, or cleanup could remove the group of a
        // lease whose owner is alive.
        let malformed = "1234 (comm) garbage tokens without numbers";
        assert_eq!(super::parse_proc_stat_starttime(malformed), None);
        // Injected classification coverage: present-but-malformed content is
        // a fail-closed error; ENOENT is the only dead-owner verdict; other
        // read failures are errors; valid content yields the start-time.
        assert_eq!(
            super::classify_stat_read(Ok(malformed.to_owned())),
            Err(super::CgroupV2Error::DelegationUnavailable)
        );
        assert_eq!(
            super::classify_stat_read(Err(io::Error::new(io::ErrorKind::NotFound, "gone"))),
            Ok(None)
        );
        assert_eq!(
            super::classify_stat_read(Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "denied"
            ))),
            Err(super::CgroupV2Error::DelegationUnavailable)
        );
        let fields = (3..=21)
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(
            super::classify_stat_read(Ok(format!("1 (init) {fields} 777 0 0"))),
            Ok(Some(777))
        );
        // ENOENT end-to-end through the real /proc read.
        assert_eq!(
            super::process_starttime(u32::MAX).expect("missing pid is not an error"),
            None
        );
    }

    #[test]
    fn parse_proc_stat_starttime_handles_comm_with_spaces_and_parens() {
        // Field 22 counting: after the last ')', the first token is state
        // (field 3), so starttime is index 19 of the remaining tokens.
        let fields = (3..=21)
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(" ");
        let stat = format!("1234 (weird comm)with) parens) {fields} 424242 99 100");
        assert_eq!(super::parse_proc_stat_starttime(&stat), Some(424242));
        assert_eq!(super::parse_proc_stat_starttime("garbage"), None);
    }

    #[test]
    fn skips_but_never_removes_a_worker_group_owned_by_a_live_supervisor() {
        // A live owner's group is skipped — never removed and never an error:
        // one host runs several workers concurrently, so an active group
        // belonging to a live host is legitimate, and the owner reaps its own
        // leases. Cross-process recovery applies only to dead owners.
        let fs = FakeCgroupFs::delegated();
        let abandoned = Path::new(ROOT).join(format!("modus-worker-{}-4-0", std::process::id()));
        fs.create_dir(&abandoned).unwrap();
        fs.set_worker_empty(&abandoned);
        assert!(
            adapter(&fs)
                .prepare_worker(identity(5), REQUIRED_POLICY)
                .is_ok()
        );
        assert!(fs.directories.lock().unwrap().contains(&abandoned));
    }

    #[test]
    fn rejects_identity_or_generation_mismatch_without_writing_cgroup_procs() {
        let fs = FakeCgroupFs::delegated();
        let mut group = adapter(&fs)
            .prepare_worker(identity(4), REQUIRED_POLICY)
            .unwrap();
        assert_eq!(
            group.verify_atomic_placement(&identity(5), 4242),
            Err(CgroupV2Error::IdentityMismatch)
        );
        assert!(fs.contents(&group.path().join("cgroup.procs")).is_empty());
    }

    #[test]
    fn rejects_control_write_or_readback_mismatch_and_removes_empty_group() {
        let fs = FakeCgroupFs::delegated();
        // The generated directory is deterministic for this test process and generation.
        let expected = adapter(&fs).worker_path_for_test(7);
        fs.deny_write(&expected.join("cpu.max"));
        assert_eq!(
            adapter(&fs)
                .prepare_worker(identity(7), REQUIRED_POLICY)
                .err(),
            Some(CgroupV2Error::LimitApplyFailed)
        );
        assert!(!fs.directories.lock().unwrap().contains(&expected));

        let fs = FakeCgroupFs::delegated();
        let expected = adapter(&fs).worker_path_for_test(11);
        fs.rewrite_after_write(&expected.join("cpu.max"), "max 100000");
        assert_eq!(
            adapter(&fs)
                .prepare_worker(identity(11), REQUIRED_POLICY)
                .err(),
            Some(CgroupV2Error::LimitApplyFailed)
        );
        assert!(!fs.directories.lock().unwrap().contains(&expected));
    }

    #[test]
    fn per_worker_memory_limit_cannot_exceed_the_aggregate_policy_ceiling() {
        let fs = FakeCgroupFs::delegated();
        let mut policy = REQUIRED_POLICY;
        policy.max_total_helper_rss_bytes = 32 * 1024 * 1024;
        let group = adapter(&fs).prepare_worker(identity(12), policy).unwrap();
        assert_eq!(fs.contents(&group.path().join("memory.max")), "33554432");
    }

    #[test]
    fn rejects_a_worker_missing_from_the_cgroup_after_mocked_clone3() {
        let fs = FakeCgroupFs::delegated();
        let identity = identity(16);
        let mut group = adapter(&fs)
            .prepare_worker(identity.clone(), REQUIRED_POLICY)
            .unwrap();

        assert_eq!(
            group.verify_atomic_placement(&identity, 6161),
            Err(CgroupV2Error::ProcessPlacementVerificationFailed)
        );
        assert_eq!(fs.cgroup_procs_write_attempts.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn refuses_cleanup_until_the_process_is_confirmed_reaped_then_removes_idempotently() {
        let fs = FakeCgroupFs::delegated();
        let mut group = adapter(&fs)
            .prepare_worker(identity(2), REQUIRED_POLICY)
            .unwrap();
        fs.kernel_places_worker(group.path(), 4242);
        group.verify_atomic_placement(&identity(2), 4242).unwrap();
        assert_eq!(group.cleanup(), Err(CgroupV2Error::CleanupFailed));
        assert!(fs.directories.lock().unwrap().contains(group.path()));

        fs.set_worker_empty(group.path());
        assert_eq!(group.cleanup(), Ok(()));
        assert_eq!(group.cleanup(), Ok(()));
        assert!(!fs.directories.lock().unwrap().contains(group.path()));
    }

    #[test]
    fn reports_cgroup_removal_failure_after_reap_instead_of_claiming_cleanup() {
        let fs = FakeCgroupFs::delegated();
        let mut group = adapter(&fs)
            .prepare_worker(identity(3), REQUIRED_POLICY)
            .unwrap();
        fs.deny_removal(group.path());
        assert_eq!(group.cleanup(), Err(CgroupV2Error::CleanupFailed));
        assert!(fs.directories.lock().unwrap().contains(group.path()));
    }

    #[test]
    fn cancellation_reaps_before_cgroup_cleanup_and_fails_closed_when_reap_is_unconfirmed() {
        let fs = FakeCgroupFs::delegated();
        let mut group = adapter(&fs)
            .prepare_worker(identity(6), REQUIRED_POLICY)
            .unwrap();
        fs.kernel_places_worker(group.path(), 4242);
        group.verify_atomic_placement(&identity(6), 4242).unwrap();
        let mut process = FixtureProcess {
            pid: 4242,
            reaped: false,
            fail_reap: true,
            fs: Arc::clone(&fs),
            group: group.path().to_path_buf(),
        };
        assert_eq!(
            terminate_worker_and_cleanup(&mut process, &mut group, Instant::now()),
            Err(CgroupV2Error::CleanupFailed)
        );
        assert!(!process.reaped);
        assert!(fs.directories.lock().unwrap().contains(group.path()));

        let fs = FakeCgroupFs::delegated();
        let mut group = adapter(&fs)
            .prepare_worker(identity(8), REQUIRED_POLICY)
            .unwrap();
        fs.kernel_places_worker(group.path(), 5252);
        group.verify_atomic_placement(&identity(8), 5252).unwrap();
        let mut process = FixtureProcess {
            pid: 5252,
            reaped: false,
            fail_reap: false,
            fs: Arc::clone(&fs),
            group: group.path().to_path_buf(),
        };
        assert_eq!(
            terminate_worker_and_cleanup(&mut process, &mut group, Instant::now()),
            Ok(())
        );
        assert!(process.reaped);
        assert!(!fs.directories.lock().unwrap().contains(group.path()));
    }

    #[test]
    fn supervisor_still_denies_after_synthetic_cgroup_setup_and_cleanup_succeed() {
        let fs = FakeCgroupFs::delegated();
        let cgroups = adapter(&fs);
        let command = serde_json::json!({
            "type": "invoke",
            "request": {
                "requestId": "fixture-request",
                "pluginId": "fixture/plugin",
                "pluginVersion": "1.0.0",
                "artifactSha256": "b".repeat(64),
                "artifactOrigin": "fixture-catalog",
                "trustLevel": "verified",
                "sessionId": "fixture-session",
                "workspaceId": "fixture-workspace",
                "runId": "fixture-run",
                "generation": 7,
                "capability": "plugin.transform",
                "payload": { "text": "synthetic" },
                "hostGrantedCapabilities": []
            }
        });
        let mut bootstrap = |provenance: &crate::HostProvenance| {
            let identity = WorkerCgroupIdentity::from_provenance(provenance);
            let mut group = cgroups
                .prepare_worker(identity.clone(), REQUIRED_POLICY)
                .map_err(|error| match error {
                    CgroupV2Error::CleanupFailed => crate::WorkerBootstrapFailure::CleanupFailed,
                    _ => crate::WorkerBootstrapFailure::CgroupDelegationUnavailable,
                })?;
            fs.kernel_places_worker(group.path(), 4242);
            group
                .verify_atomic_placement(&identity, 4242)
                .map_err(|_| crate::WorkerBootstrapFailure::CgroupPlacementVerificationFailed)?;
            fs.set_worker_empty(group.path());
            group
                .cleanup()
                .map_err(|_| crate::WorkerBootstrapFailure::CleanupFailed)?;
            Ok(())
        };
        let mut supervisor = crate::SupervisorService::default();
        let response = supervisor
            .handle_command_with_bootstrap(&serde_json::to_vec(&command).unwrap(), &mut bootstrap);
        assert!(matches!(
            response,
            Some(crate::WorkerInvocationResponse::Denied { reason, .. })
                if reason.contains("before artifact transfer")
        ));
        assert_eq!(supervisor.session_count(), 1);
        assert_eq!(fs.directories.lock().unwrap().len(), 1);
    }

    #[test]
    fn termination_fails_closed_when_cgroup_kill_is_unavailable_or_not_applied() {
        let fs = FakeCgroupFs::delegated();
        let mut group = adapter(&fs)
            .prepare_worker(identity(18), REQUIRED_POLICY)
            .unwrap();
        fs.kernel_places_worker(group.path(), 6262);
        group.verify_atomic_placement(&identity(18), 6262).unwrap();
        fs.deny_write(&group.path().join("cgroup.kill"));
        let mut process = FixtureProcess {
            pid: 6262,
            reaped: false,
            fail_reap: false,
            fs: Arc::clone(&fs),
            group: group.path().to_path_buf(),
        };

        assert_eq!(
            terminate_worker_and_cleanup(&mut process, &mut group, Instant::now()),
            Err(CgroupV2Error::CleanupFailed)
        );
        assert!(!process.reaped);
        assert!(fs.directories.lock().unwrap().contains(group.path()));
    }

    struct FixtureProcess {
        pid: u32,
        reaped: bool,
        fail_reap: bool,
        fs: Arc<FakeCgroupFs>,
        group: PathBuf,
    }

    impl super::WorkerTerminator for FixtureProcess {
        fn process_id(&self) -> u32 {
            self.pid
        }

        fn terminate_and_reap(&mut self, _deadline: Instant) -> Result<(), ()> {
            if self.fail_reap {
                return Err(());
            }
            self.reaped = true;
            self.fs.set_worker_empty(&self.group);
            Ok(())
        }
    }
}
