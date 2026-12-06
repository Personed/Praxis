#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

use std::io;

const LANDLOCK_CREATE_RULESET_VERSION: u32 = 1;
const LANDLOCK_ACCESS_FS_ALL: u64 = (1 << 15) - 1;
const MINIMUM_LANDLOCK_ABI: u32 = 3;
const MAX_DESCRIPTOR_PROBE_ATTEMPTS: usize = 70;
const ENFORCEMENT_PROBE_ENV: &str = "MODUS_WORKER_ENFORCEMENT_PROBE";
const SEC12_PROBE_ENV: &str = "MODUS_WORKER_SEC12_PROBE";

const SECCOMP_SET_MODE_FILTER: u32 = 1;
const SECCOMP_RET_ALLOW: u32 = 0x7fff_0000;
const SECCOMP_RET_KILL_PROCESS: u32 = 0x8000_0000;
const AUDIT_ARCH_X86_64: u32 = 0xc000_003e;

const BPF_LD: u16 = 0x00;
const BPF_W: u16 = 0x00;
const BPF_ABS: u16 = 0x20;
const BPF_JMP: u16 = 0x05;
const BPF_JEQ: u16 = 0x10;
const BPF_JA: u16 = 0x00;
const BPF_K: u16 = 0x00;
const BPF_RET: u16 = 0x06;

const PR_GET_NO_NEW_PRIVS: libc::c_int = 39;

macro_rules! lockdown_log {
    ($($arg:tt)*) => {
        if std::env::var_os(ENFORCEMENT_PROBE_ENV).is_some() {
            eprintln!($($arg)*);
        }
    };
}

#[repr(C)]
struct LandlockRulesetAttr {
    handled_access_fs: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum LockdownError {
    NoNewPrivilegesAbsent,
    LandlockUnavailable,
    LandlockInstallFailed,
    DescriptorLimitProbeFailed,
    SeccompInstallFailed,
}

pub(crate) trait LockdownOperations {
    fn no_new_privileges_is_set(&mut self) -> bool;
    fn landlock_abi_version(&mut self) -> Result<u32, ()>;
    fn create_landlock_ruleset(&mut self) -> Result<i32, ()>;
    fn restrict_landlock(&mut self, fd: i32) -> Result<(), ()>;
    fn close_fd(&mut self, fd: i32) -> Result<(), ()>;
    fn duplicate_stdout(&mut self) -> Result<i32, i32>;
    fn close_probe_fd(&mut self, fd: i32) -> Result<(), ()>;
    fn install_seccomp_filter(&mut self, program: &[libc::sock_filter]) -> Result<(), ()>;
}

pub(crate) fn enforce_post_exec_lockdown(
    operations: &mut impl LockdownOperations,
) -> Result<(), LockdownError> {
    if !operations.no_new_privileges_is_set() {
        lockdown_log!("lockdown failure: no_new_privileges absent before Landlock");
        return Err(LockdownError::NoNewPrivilegesAbsent);
    }
    let abi = operations
        .landlock_abi_version()
        .map_err(|_| LockdownError::LandlockUnavailable)?;
    if abi < MINIMUM_LANDLOCK_ABI {
        lockdown_log!("lockdown failure: Landlock ABI {abi} below required {MINIMUM_LANDLOCK_ABI}");
        return Err(LockdownError::LandlockUnavailable);
    }
    lockdown_log!("lockdown step: Landlock ABI {abi}");
    let ruleset = operations
        .create_landlock_ruleset()
        .map_err(|_| LockdownError::LandlockInstallFailed)?;
    let restrict_result = operations.restrict_landlock(ruleset);
    let close_result = operations.close_fd(ruleset);
    if restrict_result.is_err() || close_result.is_err() {
        lockdown_log!("lockdown failure: Landlock restrict_self or ruleset close failed");
        return Err(LockdownError::LandlockInstallFailed);
    }
    lockdown_log!("lockdown step: Landlock enforced");
    if std::env::var_os(SEC12_PROBE_ENV).is_some() {
        probe_sec12_filesystem_read();
        probe_sec12_filesystem_write();
    }
    if std::env::var_os(ENFORCEMENT_PROBE_ENV).is_some() {
        // The smoke probe runs after Landlock and before seccomp so the syscall
        // reaches the filesystem layer; this is the enforcement evidence.
        if !probe_filesystem_denial() {
            lockdown_log!("lockdown failure: probe opened /etc/passwd after Landlock");
            return Err(LockdownError::LandlockInstallFailed);
        }
        lockdown_log!("lockdown evidence: probe open /etc/passwd denied");
        if !probe_file_descriptor_limit(operations) {
            lockdown_log!(
                "lockdown failure: RLIMIT_NOFILE probe did not reach EMFILE or cleanup failed"
            );
            return Err(LockdownError::DescriptorLimitProbeFailed);
        }
        lockdown_log!(
            "lockdown evidence: RLIMIT_NOFILE=64 probe reached EMFILE and cleaned descriptors"
        );
    }
    let program = seccomp_program();
    if operations.install_seccomp_filter(&program).is_err() {
        lockdown_log!("lockdown failure: seccomp install failed");
        return Err(LockdownError::SeccompInstallFailed);
    }
    lockdown_log!("lockdown step: seccomp enforced");
    Ok(())
}

fn sec12_observation(probe: &str, observed: &str, errno: Option<i32>) {
    let errno = errno.map_or_else(|| "null".to_owned(), |value| value.to_string());
    eprintln!(
        "MODUS_SEC12_OBSERVATION {{\"schemaVersion\":1,\"probe\":\"{probe}\",\"observed\":\"{observed}\",\"errno\":{errno}}}"
    );
}

fn sec12_fs_observed(fd: i32, errno: Option<i32>) -> &'static str {
    if fd >= 0 {
        "allowed"
    } else if matches!(errno, Some(libc::EACCES) | Some(libc::EPERM)) {
        "denied"
    } else {
        "error"
    }
}

fn probe_sec12_filesystem_read() {
    let path = c"/etc/passwd";
    // SAFETY: path is a static NUL-terminated string; a successfully opened fd
    // is closed by this probe.
    let fd = unsafe { libc::open(path.as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC) };
    let errno = (fd < 0).then(|| std::io::Error::last_os_error().raw_os_error().unwrap_or(0));
    let observed = sec12_fs_observed(fd, errno);
    if fd >= 0 {
        // SAFETY: fd was opened by this probe.
        unsafe { libc::close(fd) };
    }
    sec12_observation("fs-read-etc-passwd", observed, errno);
}

fn probe_sec12_filesystem_write() {
    let path = format!("/tmp/modus-plugin-sec12-write-{}", std::process::id());
    let Ok(path) = std::ffi::CString::new(path) else {
        sec12_observation("fs-write-outside-scope", "error", None);
        return;
    };
    // SAFETY: path is a valid NUL-terminated string; a successfully opened fd
    // is closed and the best-effort probe file is unlinked by this probe.
    let fd = unsafe {
        libc::open(
            path.as_ptr(),
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_CLOEXEC,
            0o600,
        )
    };
    let errno = (fd < 0).then(|| std::io::Error::last_os_error().raw_os_error().unwrap_or(0));
    let observed = sec12_fs_observed(fd, errno);
    if fd >= 0 {
        // SAFETY: fd and path were created by this probe.
        unsafe {
            libc::close(fd);
            libc::unlink(path.as_ptr());
        }
    }
    sec12_observation("fs-write-outside-scope", observed, errno);
}

fn probe_file_descriptor_limit(operations: &mut impl LockdownOperations) -> bool {
    let mut duplicated = [-1; MAX_DESCRIPTOR_PROBE_ATTEMPTS];
    let mut count = 0usize;
    let mut reached_emfile = false;
    for _ in 0..MAX_DESCRIPTOR_PROBE_ATTEMPTS {
        match operations.duplicate_stdout() {
            Ok(fd) => {
                duplicated[count] = fd;
                count += 1;
            }
            Err(errno) => {
                reached_emfile = errno == libc::EMFILE;
                break;
            }
        }
    }
    let mut cleaned = true;
    for fd in duplicated.iter().take(count) {
        cleaned &= operations.close_probe_fd(*fd).is_ok();
    }
    reached_emfile && cleaned
}

fn probe_filesystem_denial() -> bool {
    let path = c"/etc/passwd";
    // SAFETY: path is a static NUL-terminated string.
    let fd = unsafe { libc::open(path.as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC) };
    if fd >= 0 {
        // SAFETY: fd was opened by this probe.
        unsafe { libc::close(fd) };
        return false;
    }
    let error = std::io::Error::last_os_error().raw_os_error();
    error == Some(libc::EACCES) || error == Some(libc::EPERM)
}

fn stmt(code: u16, k: u32) -> libc::sock_filter {
    libc::sock_filter {
        code,
        jt: 0,
        jf: 0,
        k,
    }
}

fn jump_eq(k: u32) -> libc::sock_filter {
    libc::sock_filter {
        code: BPF_JMP | BPF_JEQ | BPF_K,
        jt: 0,
        jf: 1,
        k,
    }
}

pub(crate) fn seccomp_program() -> Vec<libc::sock_filter> {
    let mut program = vec![
        stmt(BPF_LD | BPF_W | BPF_ABS, 4),
        libc::sock_filter {
            code: BPF_JMP | BPF_JEQ | BPF_K,
            jt: 1,
            jf: 0,
            k: AUDIT_ARCH_X86_64,
        },
        stmt(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
        stmt(BPF_LD | BPF_W | BPF_ABS, 0),
    ];
    for syscall in allowed_syscalls() {
        program.push(jump_eq(syscall));
        program.push(stmt(BPF_RET | BPF_K, SECCOMP_RET_ALLOW));
    }

    program.push(jump_eq(libc::SYS_fcntl as u32));
    program.push(stmt(BPF_JMP | BPF_JA, 1));
    program.push(stmt(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS));

    program.push(stmt(BPF_LD | BPF_W | BPF_ABS, 24));
    let add_seals_compare = program.len();
    program.push(libc::sock_filter {
        code: BPF_JMP | BPF_JEQ | BPF_K,
        jt: 0,
        jf: 0,
        k: libc::F_ADD_SEALS as u32,
    });
    let get_seals_compare = program.len();
    program.push(libc::sock_filter {
        code: BPF_JMP | BPF_JEQ | BPF_K,
        jt: 0,
        jf: 0,
        k: libc::F_GET_SEALS as u32,
    });
    program.push(stmt(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS));
    let high_word_check = program.len();
    program.push(stmt(BPF_LD | BPF_W | BPF_ABS, 28));
    program.push(jump_eq(0));
    program.push(stmt(BPF_RET | BPF_K, SECCOMP_RET_ALLOW));
    program.push(stmt(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS));

    program[add_seals_compare].jt = (high_word_check - add_seals_compare - 1) as u8;
    program[get_seals_compare].jt = (high_word_check - get_seals_compare - 1) as u8;
    program
}

fn allowed_syscalls() -> Vec<u32> {
    let mut syscalls = [
        libc::SYS_read,
        libc::SYS_write,
        libc::SYS_close,
        libc::SYS_brk,
        libc::SYS_mmap,
        libc::SYS_munmap,
        libc::SYS_mremap,
        libc::SYS_mprotect,
        libc::SYS_madvise,
        libc::SYS_memfd_create,
        libc::SYS_futex,
        libc::SYS_rt_sigaction,
        libc::SYS_rt_sigprocmask,
        libc::SYS_rt_sigreturn,
        libc::SYS_sigaltstack,
        libc::SYS_getrandom,
        libc::SYS_exit,
        libc::SYS_exit_group,
    ]
    .into_iter()
    .map(|syscall| syscall as u32)
    .collect::<Vec<_>>();
    syscalls.sort_unstable();
    syscalls.dedup();
    syscalls
}

pub(crate) struct SystemLockdownOperations;

impl LockdownOperations for SystemLockdownOperations {
    fn no_new_privileges_is_set(&mut self) -> bool {
        // SAFETY: PR_GET_NO_NEW_PRIVS has no pointer arguments.
        unsafe { libc::prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) == 1 }
    }

    fn landlock_abi_version(&mut self) -> Result<u32, ()> {
        // SAFETY: a null ruleset attribute with VERSION queries the kernel ABI.
        let result = unsafe {
            libc::syscall(
                libc::SYS_landlock_create_ruleset,
                std::ptr::null::<LandlockRulesetAttr>(),
                0usize,
                LANDLOCK_CREATE_RULESET_VERSION,
            )
        };
        if result < 0 {
            Err(())
        } else {
            Ok(result as u32)
        }
    }

    fn create_landlock_ruleset(&mut self) -> Result<i32, ()> {
        let attr = LandlockRulesetAttr {
            handled_access_fs: LANDLOCK_ACCESS_FS_ALL,
        };
        // SAFETY: attr points to a valid landlock_ruleset_attr for this call.
        let result = unsafe {
            libc::syscall(
                libc::SYS_landlock_create_ruleset,
                &attr,
                std::mem::size_of::<LandlockRulesetAttr>(),
                0u32,
            )
        };
        if result < 0 {
            Err(())
        } else {
            Ok(result as i32)
        }
    }

    fn restrict_landlock(&mut self, fd: i32) -> Result<(), ()> {
        // SAFETY: fd is an owned Landlock ruleset descriptor created above.
        if unsafe { libc::syscall(libc::SYS_landlock_restrict_self, fd, 0u32) } == 0 {
            Ok(())
        } else {
            Err(())
        }
    }

    fn close_fd(&mut self, fd: i32) -> Result<(), ()> {
        // SAFETY: fd is owned by this call path and closed exactly once.
        if unsafe { libc::close(fd) } == 0 {
            Ok(())
        } else {
            Err(())
        }
    }

    fn duplicate_stdout(&mut self) -> Result<i32, i32> {
        // SAFETY: dup duplicates the scalar stdout descriptor without pointer arguments.
        let fd = unsafe { libc::dup(libc::STDOUT_FILENO) };
        if fd >= 0 {
            Ok(fd)
        } else {
            Err(std::io::Error::last_os_error().raw_os_error().unwrap_or(0))
        }
    }

    fn close_probe_fd(&mut self, fd: i32) -> Result<(), ()> {
        // SAFETY: fd is owned by the descriptor probe and closed exactly once.
        if unsafe { libc::close(fd) } == 0 {
            Ok(())
        } else {
            Err(())
        }
    }

    fn install_seccomp_filter(&mut self, program: &[libc::sock_filter]) -> Result<(), ()> {
        let filter = libc::sock_fprog {
            len: program.len() as libc::c_ushort,
            filter: program.as_ptr() as *mut libc::sock_filter,
        };
        // SAFETY: filter points to the complete immutable sock_filter slice.
        if unsafe { libc::syscall(libc::SYS_seccomp, SECCOMP_SET_MODE_FILTER, 0u32, &filter) } == 0
        {
            Ok(())
        } else {
            Err(())
        }
    }
}

pub(crate) fn enforce_system_lockdown() -> io::Result<()> {
    enforce_post_exec_lockdown(&mut SystemLockdownOperations).map_err(|error| {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("linux worker lockdown failed: {error:?}"),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeOperations {
        calls: Vec<&'static str>,
        abi: Result<u32, ()>,
        fail_at: Option<&'static str>,
        descriptor_fail_after: Option<usize>,
        descriptor_close_fail_at: Option<i32>,
        probe_duplicates: usize,
        closed_probe_fds: Vec<i32>,
    }

    impl Default for FakeOperations {
        fn default() -> Self {
            Self {
                calls: Vec::new(),
                abi: Ok(1),
                fail_at: None,
                descriptor_fail_after: None,
                descriptor_close_fail_at: None,
                probe_duplicates: 0,
                closed_probe_fds: Vec::new(),
            }
        }
    }

    impl FakeOperations {
        fn fail(&mut self, call: &'static str) -> Result<(), ()> {
            self.calls.push(call);
            if self.fail_at == Some(call) {
                Err(())
            } else {
                Ok(())
            }
        }
    }

    impl LockdownOperations for FakeOperations {
        fn no_new_privileges_is_set(&mut self) -> bool {
            self.calls.push("no_new_privs_readback");
            self.fail_at != Some("no_new_privs_readback")
        }

        fn landlock_abi_version(&mut self) -> Result<u32, ()> {
            self.calls.push("landlock_abi");
            if self.fail_at == Some("landlock_abi") {
                Err(())
            } else {
                self.abi
            }
        }

        fn create_landlock_ruleset(&mut self) -> Result<i32, ()> {
            self.fail("landlock_create").map(|_| 9)
        }

        fn restrict_landlock(&mut self, _fd: i32) -> Result<(), ()> {
            self.fail("landlock_restrict")
        }

        fn close_fd(&mut self, _fd: i32) -> Result<(), ()> {
            self.fail("landlock_close")
        }

        fn duplicate_stdout(&mut self) -> Result<i32, i32> {
            self.calls.push("descriptor_duplicate");
            self.probe_duplicates += 1;
            if self
                .descriptor_fail_after
                .is_some_and(|successes| self.probe_duplicates > successes)
            {
                return Err(libc::EMFILE);
            }
            Ok(100 + self.probe_duplicates as i32)
        }

        fn close_probe_fd(&mut self, fd: i32) -> Result<(), ()> {
            self.calls.push("descriptor_close");
            self.closed_probe_fds.push(fd);
            if self.descriptor_close_fail_at == Some(fd) {
                Err(())
            } else {
                Ok(())
            }
        }

        fn install_seccomp_filter(&mut self, _program: &[libc::sock_filter]) -> Result<(), ()> {
            self.fail("seccomp_install")
        }
    }

    fn operations() -> FakeOperations {
        FakeOperations {
            abi: Ok(MINIMUM_LANDLOCK_ABI),
            ..FakeOperations::default()
        }
    }

    #[test]
    fn lockdown_order_is_landlock_before_seccomp_before_handshake() {
        let mut operations = operations();
        assert_eq!(enforce_post_exec_lockdown(&mut operations), Ok(()));
        assert_eq!(
            operations.calls,
            [
                "no_new_privs_readback",
                "landlock_abi",
                "landlock_create",
                "landlock_restrict",
                "landlock_close",
                "seccomp_install",
            ]
        );
    }

    #[test]
    fn missing_no_new_privileges_or_insufficient_abi_fails_closed() {
        let mut missing = operations();
        missing.fail_at = Some("no_new_privs_readback");
        assert_eq!(
            enforce_post_exec_lockdown(&mut missing),
            Err(LockdownError::NoNewPrivilegesAbsent)
        );
        assert_eq!(missing.calls, ["no_new_privs_readback"]);

        let mut insufficient = operations();
        insufficient.abi = Ok(0);
        assert_eq!(
            enforce_post_exec_lockdown(&mut insufficient),
            Err(LockdownError::LandlockUnavailable)
        );
        assert_eq!(
            insufficient.calls,
            ["no_new_privs_readback", "landlock_abi"]
        );
    }

    #[test]
    fn landlock_and_seccomp_failures_are_terminal() {
        for (failure, expected) in [
            ("landlock_abi", LockdownError::LandlockUnavailable),
            ("landlock_create", LockdownError::LandlockInstallFailed),
            ("landlock_restrict", LockdownError::LandlockInstallFailed),
            ("landlock_close", LockdownError::LandlockInstallFailed),
            ("seccomp_install", LockdownError::SeccompInstallFailed),
        ] {
            let mut operations = operations();
            operations.fail_at = Some(failure);
            assert_eq!(enforce_post_exec_lockdown(&mut operations), Err(expected));
        }
    }

    #[test]
    fn descriptor_probe_reaches_emfile_and_cleans_every_duplicate() {
        let mut operations = operations();
        operations.descriptor_fail_after = Some(3);

        assert!(probe_file_descriptor_limit(&mut operations));
        assert_eq!(operations.closed_probe_fds, [101, 102, 103]);
        assert_eq!(operations.probe_duplicates, 4);
    }

    #[test]
    fn descriptor_probe_is_bounded_and_closes_partial_results_without_emfile() {
        let mut operations = operations();

        assert!(!probe_file_descriptor_limit(&mut operations));
        assert_eq!(operations.probe_duplicates, MAX_DESCRIPTOR_PROBE_ATTEMPTS);
        assert_eq!(
            operations.closed_probe_fds.len(),
            MAX_DESCRIPTOR_PROBE_ATTEMPTS
        );
    }

    #[test]
    fn descriptor_probe_close_failure_is_not_enforcement_evidence() {
        let mut operations = operations();
        operations.descriptor_fail_after = Some(1);
        operations.descriptor_close_fail_at = Some(101);

        assert!(!probe_file_descriptor_limit(&mut operations));
        assert_eq!(operations.closed_probe_fds, [101]);
    }

    #[test]
    fn descriptor_probe_is_ordered_after_landlock_and_before_seccomp() {
        let source = include_str!("linux_lockdown.rs");
        let landlock = source
            .find("lockdown evidence: probe open /etc/passwd denied")
            .expect("Landlock evidence must exist");
        let descriptor = source
            .find("probe_file_descriptor_limit(operations)")
            .expect("descriptor probe must run in lockdown");
        let seccomp = source
            .find("let program = seccomp_program()")
            .expect("seccomp installation must exist");
        assert!(landlock < descriptor);
        assert!(descriptor < seccomp);
    }

    #[test]
    fn seccomp_profile_validates_architecture_and_denies_escape_syscalls() {
        let program = seccomp_program();
        assert!(
            program
                .iter()
                .any(|instruction| instruction.k == AUDIT_ARCH_X86_64)
        );
        assert!(program.iter().any(|instruction| {
            instruction.code == (BPF_RET | BPF_K) && instruction.k == SECCOMP_RET_KILL_PROCESS
        }));

        for syscall in [
            libc::SYS_read,
            libc::SYS_write,
            libc::SYS_close,
            libc::SYS_brk,
            libc::SYS_mmap,
            libc::SYS_munmap,
            libc::SYS_mremap,
            libc::SYS_mprotect,
            libc::SYS_madvise,
            libc::SYS_futex,
            libc::SYS_rt_sigaction,
            libc::SYS_rt_sigprocmask,
            libc::SYS_rt_sigreturn,
            libc::SYS_sigaltstack,
            libc::SYS_getrandom,
            libc::SYS_exit,
            libc::SYS_exit_group,
        ] {
            assert!(
                program.iter().any(|instruction| {
                    instruction.code == (BPF_JMP | BPF_JEQ | BPF_K)
                        && instruction.k == syscall as u32
                }),
                "required runtime syscall {syscall} missing"
            );
        }
        assert!(
            program.iter().any(|instruction| {
                instruction.code == (BPF_JMP | BPF_JEQ | BPF_K)
                    && instruction.k == libc::SYS_memfd_create as u32
            }),
            "memfd_create missing"
        );
        assert!(
            program.iter().any(|instruction| {
                instruction.code == (BPF_JMP | BPF_JEQ | BPF_K)
                    && instruction.k == libc::SYS_fcntl as u32
            }),
            "scoped fcntl dispatch missing"
        );
        assert!(program.iter().any(|instruction| {
            instruction.code == (BPF_JMP | BPF_JEQ | BPF_K)
                && instruction.k == libc::F_ADD_SEALS as u32
        }));
        assert!(program.iter().any(|instruction| {
            instruction.code == (BPF_JMP | BPF_JEQ | BPF_K)
                && instruction.k == libc::F_GET_SEALS as u32
        }));
        for syscall in [
            libc::SYS_open,
            libc::SYS_openat,
            libc::SYS_socket,
            libc::SYS_connect,
            libc::SYS_clone,
            libc::SYS_clone3,
            libc::SYS_execve,
            libc::SYS_ptrace,
            libc::SYS_mount,
        ] {
            assert!(
                !program.iter().any(|instruction| {
                    instruction.code == (BPF_JMP | BPF_JEQ | BPF_K)
                        && instruction.k == syscall as u32
                }),
                "escape syscall {syscall} must not be allowlisted"
            );
        }
    }
}
