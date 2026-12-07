//! Bundled worker endpoint.
//!
//! The binary completes the bounded protocol handshake under platform lockdown
//! and then executes host-dispatched wasm artifacts. In the shared session
//! protocol mode (`MODUS_WORKER_SESSION_PROTOCOL`, injected only by the
//! host-side launch) it runs `plugin.wasm.invoke` executions whose artifact
//! bytes, limits, and hostcalls are constrained by the host session; in the
//! legacy opcode mode it serves the bounded load/invoke loop. It does not
//! claim OS isolation by itself: enforcement comes from the supervisor's
//! cgroup/namespace placement plus its own pre-handshake lockdown.

use std::io::{self, Read, Write};
use std::sync::{Arc, Mutex, MutexGuard};

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod linux_lockdown;
pub mod wasm_runtime;

use base64::Engine;
use modus_plugin_execution_protocol::{
    HostFrame, MAX_IPC_FRAME_BYTES, MAX_WASM_ARTIFACT_BYTES, MAX_WASM_FRAME_BYTES,
    PROTOCOL_VERSION, ProtocolError, WASM_CAPABILITY_FS_READ, WASM_HOST_INVOKE_OPCODE,
    WASM_HOST_LOAD_OPCODE, WasmHostcallRequest, WasmHostcallResponse, WasmInvokeRequest,
    WasmInvokeResult, WasmLoadResult, WasmOperationTelemetry, WorkerExecutionOutcome, WorkerFrame,
    decode_binary_frame, decode_host_frame, decode_wasm_hostcall_request,
    decode_wasm_hostcall_response, decode_wasm_load_payload, decode_worker_bootstrap_ready,
    encode_wasm_hostcall_request, encode_wasm_hostcall_response, encode_wasm_invoke_result,
    encode_wasm_load_result, encode_worker_frame,
};
use wasm_runtime::{
    ComputeRuntime, DEFAULT_FUEL_LIMIT, DEFAULT_MEMORY_LIMIT_BYTES, WasmHostcallChannel,
};

pub struct SharedIo<T> {
    inner: Arc<Mutex<T>>,
}

impl<T> SharedIo<T> {
    pub fn new(inner: T) -> Self {
        Self {
            inner: Arc::new(Mutex::new(inner)),
        }
    }

    pub fn lock(&self) -> MutexGuard<'_, T> {
        self.inner.lock().expect("shared worker io poisoned")
    }
}

impl<T> Clone for SharedIo<T> {
    fn clone(&self) -> Self {
        Self {
            inner: Arc::clone(&self.inner),
        }
    }
}

impl<T: Read> Read for SharedIo<T> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.lock().read(buffer)
    }
}

impl<T: Write> Write for SharedIo<T> {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.lock().write(buffer)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.lock().flush()
    }
}

pub const BOOTSTRAP_CHALLENGE_ENV: &str = "MODUS_WORKER_BOOTSTRAP_CHALLENGE";

/// Perform the inert worker-side handshake over bounded IPC streams.

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub fn enforce_platform_lockdown() -> io::Result<()> {
    linux_lockdown::enforce_system_lockdown()
}

#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
pub fn enforce_platform_lockdown() -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "post-exec Linux lockdown is unavailable on this platform",
    ))
}

pub fn run_bootstrap<R: Read + Send + 'static, W: Write + Send + 'static>(
    mut input: SharedIo<R>,
    mut output: SharedIo<W>,
    challenge: &str,
) -> Result<(), ProtocolError> {
    let hello = encode_worker_frame(&WorkerFrame::Hello {
        protocol_version: PROTOCOL_VERSION,
        challenge: challenge.to_owned(),
    })?;
    output
        .write_all(&hello)
        .and_then(|()| output.flush())
        .map_err(|error| ProtocolError::IoFailure(error.kind()))?;

    let frame = read_bounded_frame(&mut input)?;
    decode_worker_bootstrap_ready(&frame)?;
    if std::env::var_os(SESSION_PROTOCOL_ENV).is_some() {
        return run_session_loop(input, output);
    }
    run_compute_loop(input, output)
}

/// Launch-environment marker selecting the shared session protocol. The
/// supervisor's process adapter sets it explicitly; it is never part of a
/// production worker environment because no production adapter exists yet.
pub const SESSION_PROTOCOL_ENV: &str = "MODUS_WORKER_SESSION_PROTOCOL";

/// Fixed readiness bytes emitted once after the post-exec lockdown, before
/// the session handshake. The length is part of the contract: the supervisor
/// consumes exactly this many bytes before framed I/O begins.
pub const CONTROLS_READY_MARKER: &[u8] = b"MODUS_WORKER_CONTROLS_READY\n";

/// Capability the host uses to execute a wasm export through the session
/// protocol. It is host-owned routing, not a plugin-declared hostcall.
pub const SESSION_EXECUTE_CAPABILITY: &str = "plugin.wasm.invoke";

const MAX_SESSION_EXPORT_CHARS: usize = 256;
// base64 inflates by 4/3; reject before decoding so artifact bytes are never
// allocated beyond the artifact ceiling (ArtifactLimitBeforeParsing).
const MAX_SESSION_ARTIFACT_BASE64_CHARS: usize = (MAX_WASM_ARTIFACT_BYTES + 2) / 3 * 4 + 4;

fn run_session_loop<R: Read + Send + 'static, W: Write + Send + 'static>(
    mut input: SharedIo<R>,
    mut output: SharedIo<W>,
) -> Result<(), ProtocolError> {
    // Ordering, precisely: the signed fuel/memory values are configured in
    // the launch environment from process birth and read back by the
    // supervisor before assessment — that is the pre-transfer evidence. This
    // runtime is constructed after the Hello/Ready exchange (the host may
    // already have written Execute bytes to the pipe), but strictly before
    // any worker-side Execute processing: no artifact byte is decoded or
    // executed without enforcement active, and construction failure exits
    // before the frame is ever read. Payload values are cross-checked
    // fail-closed at execution time.
    let env_fuel = std::env::var("MODUS_WORKER_FUEL_LIMIT")
        .ok()
        .and_then(|raw| raw.parse::<u64>().ok());
    let env_memory = std::env::var("MODUS_WORKER_MEMORY_LIMIT_BYTES")
        .ok()
        .and_then(|raw| raw.parse::<u64>().ok());
    // Fail closed before reading any Execute frame: without valid birth-time
    // limits and a constructed enforcement runtime, the worker never reads,
    // decodes, processes, or executes the frame. The pre-transfer evidence
    // remains the launch environment plus the supervisor's exact-PID readback
    // before assessment.
    let (Some(fuel), Some(memory)) = (env_fuel, env_memory) else {
        return Err(ProtocolError::InvalidState);
    };
    let runtime = ComputeRuntime::new(fuel.min(DEFAULT_FUEL_LIMIT), memory as usize)
        .map_err(|_| ProtocolError::InvalidState)?;
    loop {
        let frame = match read_bounded_frame(&mut input) {
            Ok(frame) => frame,
            Err(ProtocolError::IoFailure(io::ErrorKind::UnexpectedEof)) => return Ok(()),
            Err(error) => return Err(error),
        };
        let host_frame = decode_host_frame(&frame)?;
        match host_frame {
            HostFrame::Execute {
                sequence,
                capability,
                payload,
                ..
            } => {
                let outcome = execute_session_capability(
                    input.clone(),
                    output.clone(),
                    &capability,
                    &payload,
                    runtime,
                );
                let complete = encode_worker_frame(&WorkerFrame::ExecutionComplete {
                    protocol_version: PROTOCOL_VERSION,
                    sequence,
                    outcome,
                })?;
                write_frame(&mut output, complete)?;
                // One execution per session generation: the host terminates
                // and reaps the worker after the first completion.
                return Ok(());
            }
            _ => return Err(ProtocolError::InvalidState),
        }
    }
}

fn execute_session_capability<R: Read + Send + 'static, W: Write + Send + 'static>(
    input: SharedIo<R>,
    output: SharedIo<W>,
    capability: &str,
    payload: &serde_json::Value,
    prebuilt_runtime: ComputeRuntime,
) -> WorkerExecutionOutcome {
    if capability != SESSION_EXECUTE_CAPABILITY {
        return WorkerExecutionOutcome::Failure {
            error: "unsupported_capability".to_owned(),
        };
    }
    let artifact_base64 = payload
        .get("artifact_base64")
        .and_then(serde_json::Value::as_str);
    let export = payload.get("export").and_then(serde_json::Value::as_str);
    let (artifact_base64, export) = match (artifact_base64, export) {
        (Some(artifact), Some(export)) => (artifact, export),
        _ => {
            return WorkerExecutionOutcome::Failure {
                error: "invalid_execute_payload".to_owned(),
            };
        }
    };
    if artifact_base64.len() > MAX_SESSION_ARTIFACT_BASE64_CHARS
        || export.len() > MAX_SESSION_EXPORT_CHARS
        || export.is_empty()
    {
        return WorkerExecutionOutcome::Failure {
            error: "execute_payload_too_large".to_owned(),
        };
    }
    let artifact = match base64::engine::general_purpose::STANDARD.decode(artifact_base64) {
        Ok(bytes) if bytes.len() <= MAX_WASM_ARTIFACT_BYTES => bytes,
        _ => {
            return WorkerExecutionOutcome::Failure {
                error: "invalid_artifact_encoding".to_owned(),
            };
        }
    };
    // Declared manifest limits are honored but can never exceed the worker's
    // hard ceilings: an absent or malformed value falls back to the default,
    // never to something larger. When the supervisor injects the limits into
    // the launch environment (active from process birth, before any byte
    // transfer), the environment is authoritative and the payload values must
    // match it exactly — a mismatch means the frame does not carry the signed
    // manifest's limits and execution fails closed.
    let parse_bounded = |payload: &serde_json::Value, key: &str, default: u64| -> u64 {
        match payload.get(key).and_then(serde_json::Value::as_u64) {
            Some(value) if value > 0 => value.min(default),
            _ => default,
        }
    };
    let env_limit = |key: &str| -> Option<u64> {
        std::env::var(key)
            .ok()
            .and_then(|raw| raw.parse::<u64>().ok())
    };
    let payload_fuel = parse_bounded(payload, "fuel_limit", DEFAULT_FUEL_LIMIT);
    let payload_memory = parse_bounded(
        payload,
        "memory_limit_bytes",
        DEFAULT_MEMORY_LIMIT_BYTES as u64,
    );
    let (fuel_limit, memory_limit) = match (
        env_limit("MODUS_WORKER_FUEL_LIMIT"),
        env_limit("MODUS_WORKER_MEMORY_LIMIT_BYTES"),
    ) {
        (Some(env_fuel), Some(env_memory)) => {
            if env_fuel != payload_fuel || env_memory != payload_memory {
                return WorkerExecutionOutcome::Failure {
                    error: "limit_mismatch_fail_closed".to_owned(),
                };
            }
            (env_fuel.min(DEFAULT_FUEL_LIMIT), env_memory)
        }
        _ => (payload_fuel, payload_memory),
    };
    // The enforcement runtime was built before any Execute frame was read;
    // the declared limits only cross-check here, never reconfigure it.
    let _ = (fuel_limit, memory_limit);
    let mut runtime = prebuilt_runtime;
    if let Err(error) = runtime.load(&artifact) {
        return WorkerExecutionOutcome::Failure {
            error: format!("compile_failed: {error}"),
        };
    }
    let hostcall = Arc::new(Mutex::new(SessionHostcallChannel {
        input,
        output,
        next_sequence: 0,
    }));
    match runtime.invoke_with_hostcall(export, &[], hostcall) {
        Ok(results) => WorkerExecutionOutcome::Success {
            result: serde_json::json!({ "results": results }),
        },
        Err(failure) => WorkerExecutionOutcome::Failure {
            error: failure.error,
        },
    }
}

/// Hostcall channel speaking the shared session protocol: every fs-read is a
/// sequenced `WorkerFrame::Invoke` answered by exactly one host completion.
struct SessionHostcallChannel<R, W> {
    input: SharedIo<R>,
    output: SharedIo<W>,
    next_sequence: u64,
}

impl<R: Read + Send, W: Write + Send> WasmHostcallChannel for SessionHostcallChannel<R, W> {
    fn fs_read(&mut self, path: &str) -> Result<Vec<u8>, String> {
        self.next_sequence += 1;
        let sequence = self.next_sequence;
        let invoke = encode_worker_frame(&WorkerFrame::Invoke {
            protocol_version: PROTOCOL_VERSION,
            sequence,
            capability: "fs-read".to_owned(),
            payload: serde_json::json!({ "path": path }),
        })
        .map_err(|error| format!("hostcall invoke encode failed: {error:?}"))?;
        {
            let mut output = self.output.lock();
            output
                .write_all(&invoke)
                .and_then(|()| output.flush())
                .map_err(|error| format!("hostcall invoke write failed: {error}"))?;
        }
        loop {
            let frame = read_bounded_frame(&mut self.input.clone())
                .map_err(|error| format!("hostcall completion read failed: {error:?}"))?;
            match decode_host_frame(&frame)
                .map_err(|error| format!("hostcall completion decode failed: {error:?}"))?
            {
                HostFrame::InvocationSucceeded {
                    sequence: answered,
                    result,
                    ..
                } if answered == sequence => {
                    let encoded = result
                        .get("bytes_base64")
                        .and_then(serde_json::Value::as_str)
                        .ok_or_else(|| "hostcall result missing bytes".to_owned())?;
                    if encoded.len() > (FsReadBrokerless::MAX_HOSTCALL_BYTES + 2) / 3 * 4 + 4 {
                        return Err("hostcall result too large".to_owned());
                    }
                    return base64::engine::general_purpose::STANDARD
                        .decode(encoded)
                        .map_err(|_| "hostcall result encoding invalid".to_owned());
                }
                HostFrame::InvocationFailed {
                    sequence: answered,
                    error,
                    ..
                } if answered == sequence => {
                    return Err(format!("hostcall denied: {error}"));
                }
                _ => return Err("hostcall protocol violation".to_owned()),
            }
        }
    }
}

// Mirror of the host broker's per-read ceiling, duplicated here so the worker
// never allocates beyond what the host could legitimately return.
struct FsReadBrokerless;
impl FsReadBrokerless {
    const MAX_HOSTCALL_BYTES: usize = 1024 * 1024;
}

#[cfg(target_os = "linux")]
fn sec12_observation(probe: &str, observed: &str, errno: Option<i32>) {
    let errno = errno.map_or_else(|| "null".to_owned(), |value| value.to_string());
    eprintln!(
        "MODUS_SEC12_OBSERVATION {{\"schemaVersion\":1,\"probe\":\"{probe}\",\"observed\":\"{observed}\",\"errno\":{errno}}}"
    );
}

#[cfg(target_os = "linux")]
fn probe_seccomp_negative_syscall() {
    match std::env::var("MODUS_WORKER_SEC12_SCENARIO").as_deref() {
        Ok("socket") => {
            sec12_observation("socket", "attempt", None);
            // SECCOMP_RET_KILL_PROCESS must kill the worker before a result is
            // emitted. The host treats SIGSYS after this attempt as denial.
            let fd = unsafe { libc::socket(libc::AF_INET, libc::SOCK_STREAM, 0) };
            if fd >= 0 {
                unsafe { libc::close(fd) };
                sec12_observation("socket", "allowed", None);
            } else {
                let errno = std::io::Error::last_os_error().raw_os_error();
                sec12_observation("socket", "returned", errno);
            }
            return;
        }
        Ok("exec") => {
            sec12_observation("exec", "attempt", None);
            let path = c"/modus-sec12-forbidden-exec";
            let argv = [path.as_ptr(), std::ptr::null()];
            let envp = [std::ptr::null()];
            // The path is intentionally nonexistent: if execve is wrongly
            // allowed the syscall returns ENOENT instead of executing a real
            // program; if seccomp is enforced the process dies before return.
            unsafe { libc::execve(path.as_ptr(), argv.as_ptr(), envp.as_ptr()) };
            let errno = std::io::Error::last_os_error().raw_os_error();
            sec12_observation("exec", "returned", errno);
            return;
        }
        Ok("mount") => {
            sec12_observation("mount", "attempt", None);
            // Propagation-only and target-rooted at the worker's own `/`: if
            // seccomp is wrongly opened this still does not mount new content,
            // while correct enforcement kills the process before return.
            let result = unsafe {
                libc::syscall(
                    libc::SYS_mount,
                    std::ptr::null::<libc::c_char>(),
                    c"/".as_ptr(),
                    std::ptr::null::<libc::c_char>(),
                    (libc::MS_PRIVATE | libc::MS_REC) as libc::c_ulong,
                    std::ptr::null::<libc::c_char>(),
                )
            };
            if result == 0 {
                sec12_observation("mount", "allowed", None);
            } else {
                let errno = std::io::Error::last_os_error().raw_os_error();
                sec12_observation("mount", "returned", errno);
            }
            return;
        }
        Ok("filesystem") => return,
        _ => {}
    }
    if std::env::var_os("MODUS_WORKER_ENFORCEMENT_PROBE").is_none() {
        return;
    }
    // The L3 smoke intentionally ends probe mode by attempting a permanently
    // forbidden socket syscall. SECCOMP_RET_KILL_PROCESS must kill the worker
    // before any socket is created; reaching the close path is a failed probe.
    let fd = unsafe { libc::socket(libc::AF_INET, libc::SOCK_STREAM, 0) };
    if fd >= 0 {
        unsafe { libc::close(fd) };
    }
}

#[cfg(not(target_os = "linux"))]
fn probe_seccomp_negative_syscall() {}

fn probe_hostcall_step(step: &str) {
    if std::env::var_os("MODUS_WORKER_ENFORCEMENT_PROBE").is_some() {
        eprintln!("hostcall step: {step}");
    }
}

const QUOTA_PROBE_ENV: &str = "MODUS_WORKER_QUOTA_PROBE";
const QUOTA_PROBE_CONTROL_BYTES: usize = 64 * 1024 * 1024;
const QUOTA_PROBE_CHUNK_BYTES: usize = 8 * 1024 * 1024;

fn allocate_touching_pages(bytes: usize) -> Vec<u8> {
    let mut chunk = vec![0u8; bytes];
    for page in chunk.chunks_mut(4096) {
        page[0] = 1;
    }
    std::hint::black_box(&chunk);
    chunk
}

/// Quota probe hook, armed only when the supervisor deliberately passes
/// MODUS_WORKER_QUOTA_PROBE through the launch allowlist. It never activates in
/// a production worker because production launches never carry that variable.
/// The hook fires on the first invoke after a fully production bootstrap, so
/// every guarantee (namespaces, Landlock, seccomp, cgroup placement, handshake)
/// is already enforced when the measurement starts.
fn quota_probe_on_invoke() {
    static ARMED: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    let Some(scenario) = ARMED.get_or_init(|| std::env::var(QUOTA_PROBE_ENV).ok()) else {
        return;
    };
    match scenario.as_str() {
        // Allocate without bound until the per-worker memory.max cgroup limit
        // triggers the OOM killer. The worker never answers this invoke; the
        // host observes the SIGKILL and the cgroup memory.events counter.
        "memory-exceed" => {
            eprintln!("quota-probe: memory-exceed allocating until OOM");
            let mut held = Vec::new();
            loop {
                held.push(allocate_touching_pages(QUOTA_PROBE_CHUNK_BYTES));
                std::hint::black_box(&held);
            }
        }
        // Allocate a bounded, below-cap amount once and keep it resident, then
        // continue the normal invoke path so the host can verify the worker is
        // healthy while holding real memory under the same cgroup limit.
        "memory-control" => {
            static FIRED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
            if !FIRED.swap(true, std::sync::atomic::Ordering::SeqCst) {
                let resident = allocate_touching_pages(QUOTA_PROBE_CONTROL_BYTES);
                eprintln!(
                    "quota-probe: memory-control resident-bytes={} first-byte={}",
                    resident.len(),
                    resident[0]
                );
                std::hint::black_box(Box::leak(Box::new(resident)));
            }
        }
        _ => {}
    }
}

struct StdioHostcallChannel<R, W> {
    input: SharedIo<R>,
    output: SharedIo<W>,
    next_sequence: u64,
}

impl<R: Read, W: Write> StdioHostcallChannel<R, W> {
    fn write_frame(&mut self, frame: Vec<u8>) -> Result<(), String> {
        let mut output = self.output.lock();
        output
            .write_all(&frame)
            .and_then(|()| output.flush())
            .map_err(|error| format!("hostcall request write failed: {error}"))
    }
}

impl<R: Read + Send, W: Write + Send> WasmHostcallChannel for StdioHostcallChannel<R, W> {
    fn fs_read(&mut self, path: &str) -> Result<Vec<u8>, String> {
        probe_hostcall_step("enter");
        self.next_sequence += 1;
        let sequence = self.next_sequence;
        let request = encode_wasm_hostcall_request(&WasmHostcallRequest {
            sequence,
            capability: "fs-read".into(),
            path: path.to_owned(),
        })
        .map_err(|error| format!("hostcall request encode failed: {error:?}"))?;
        probe_hostcall_step("before-write");
        self.write_frame(request)?;
        probe_hostcall_step("after-write");
        let mut input = self.input.clone();
        probe_hostcall_step("before-read");
        let frame = read_bounded_wasm_frame(&mut input)
            .map_err(|error| format!("hostcall response read failed: {error:?}"))?;
        probe_hostcall_step("after-read");
        let response = decode_wasm_hostcall_response(&frame)
            .map_err(|error| format!("hostcall response decode failed: {error:?}"))?;
        if response.sequence() != sequence {
            return Err("hostcall response sequence mismatch".into());
        }
        match response {
            WasmHostcallResponse::Allowed { data, .. } => Ok(data),
            WasmHostcallResponse::Denied { reason, .. } => Err(reason),
        }
    }
}

fn run_compute_loop<R: Read + Send + 'static, W: Write + Send + 'static>(
    mut input: SharedIo<R>,
    mut output: SharedIo<W>,
) -> Result<(), ProtocolError> {
    let mut runtime = ComputeRuntime::new(DEFAULT_FUEL_LIMIT, DEFAULT_MEMORY_LIMIT_BYTES)
        .map_err(|_| ProtocolError::InvalidState)?;
    let hostcall = Arc::new(Mutex::new(StdioHostcallChannel {
        input: input.clone(),
        output: output.clone(),
        next_sequence: 0,
    }));
    let mut fs_read_enabled = false;
    loop {
        let frame = match read_bounded_wasm_frame(&mut input) {
            Ok(frame) => frame,
            Err(ProtocolError::IoFailure(io::ErrorKind::UnexpectedEof)) => {
                probe_seccomp_negative_syscall();
                return Ok(());
            }
            Err(error) => return Err(error),
        };
        let (opcode, payload) = decode_binary_frame(&frame)?;
        match opcode {
            WASM_HOST_LOAD_OPCODE => {
                let result = if payload.len() >= 24 && payload.len() - 24 > MAX_WASM_ARTIFACT_BYTES
                {
                    let telemetry = operation_telemetry(&runtime);
                    WasmLoadResult::CompileFailed {
                        error: "artifact too large".to_owned(),
                        telemetry,
                    }
                } else {
                    match decode_wasm_load_payload(payload) {
                        Err(_) => {
                            let telemetry = operation_telemetry(&runtime);
                            WasmLoadResult::CompileFailed {
                                error: "invalid load payload".to_owned(),
                                telemetry,
                            }
                        }
                        Ok((fuel_limit, memory_limit, capability_mask, artifact)) => {
                            if fuel_limit == 0
                                || memory_limit == 0
                                || capability_mask & !WASM_CAPABILITY_FS_READ != 0
                            {
                                let telemetry = operation_telemetry(&runtime);
                                WasmLoadResult::CompileFailed {
                                    error: "invalid load limits or capabilities".to_owned(),
                                    telemetry,
                                }
                            } else {
                                match runtime.load(artifact) {
                                    Ok(()) => {
                                        runtime.set_limits(fuel_limit, memory_limit);
                                        fs_read_enabled =
                                            capability_mask & WASM_CAPABILITY_FS_READ != 0;
                                        let telemetry = operation_telemetry(&runtime);
                                        WasmLoadResult::Compiled { telemetry }
                                    }
                                    Err(error) => {
                                        let telemetry = operation_telemetry(&runtime);
                                        WasmLoadResult::CompileFailed { error, telemetry }
                                    }
                                }
                            }
                        }
                    }
                };
                write_frame(&mut output, encode_wasm_load_result(&result)?)?;
            }
            WASM_HOST_INVOKE_OPCODE => {
                let request: WasmInvokeRequest =
                    serde_json::from_slice(payload).map_err(|_| ProtocolError::InvalidJson)?;
                quota_probe_on_invoke();
                let telemetry = operation_telemetry(&runtime);
                let outcome = if fs_read_enabled {
                    runtime.invoke_with_hostcall(&request.function, &request.args, hostcall.clone())
                } else {
                    runtime.invoke(&request.function, &request.args)
                };
                let result = match outcome {
                    Ok(results) => WasmInvokeResult::Success { results, telemetry },
                    Err(failure) if failure.trapped => WasmInvokeResult::Trap {
                        error: failure.error,
                        telemetry,
                    },
                    Err(failure) => WasmInvokeResult::Failed {
                        error: failure.error,
                        telemetry,
                    },
                };
                write_frame(&mut output, encode_wasm_invoke_result(&result)?)?;
            }
            _ => return Err(ProtocolError::InvalidJson),
        }
    }
}

fn operation_telemetry(runtime: &ComputeRuntime) -> WasmOperationTelemetry {
    let (fuel_limit, memory_limit_bytes) = runtime.telemetry();
    WasmOperationTelemetry {
        fuel_limit,
        memory_limit_bytes,
        compile_status: if runtime.has_module() {
            "compiled"
        } else {
            "not-loaded"
        }
        .to_owned(),
    }
}

fn write_frame<W: Write>(output: &mut W, frame: Vec<u8>) -> Result<(), ProtocolError> {
    output
        .write_all(&frame)
        .and_then(|()| output.flush())
        .map_err(|error| ProtocolError::IoFailure(error.kind()))
}

fn read_bounded_wasm_frame<R: Read>(input: &mut R) -> Result<Vec<u8>, ProtocolError> {
    let mut header = [0; 4];
    input
        .read_exact(&mut header)
        .map_err(|error| ProtocolError::IoFailure(error.kind()))?;
    let payload_length = u32::from_be_bytes(header) as usize;
    let frame_length = payload_length
        .checked_add(header.len())
        .ok_or(ProtocolError::FrameTooLarge)?;
    if payload_length == 0 {
        return Err(ProtocolError::InvalidLength);
    }
    if frame_length > MAX_WASM_FRAME_BYTES {
        return Err(ProtocolError::FrameTooLarge);
    }

    let mut frame = Vec::with_capacity(frame_length);
    frame.extend_from_slice(&header);
    frame.resize(frame_length, 0);
    input
        .read_exact(&mut frame[header.len()..])
        .map_err(|error| ProtocolError::IoFailure(error.kind()))?;
    Ok(frame)
}

fn read_bounded_frame<R: Read>(input: &mut R) -> Result<Vec<u8>, ProtocolError> {
    let mut header = [0; 4];
    input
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
    input
        .read_exact(&mut frame[header.len()..])
        .map_err(|error| ProtocolError::IoFailure(error.kind()))?;
    Ok(frame)
}

pub fn bootstrap_error_to_io(error: ProtocolError) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error)
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;
    use modus_plugin_execution_protocol::{
        ProtocolError, decode_worker_bootstrap_ready, validate_worker_bootstrap_hello,
    };

    const CHALLENGE: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn framed(payload: &[u8]) -> Vec<u8> {
        let mut frame = (payload.len() as u32).to_be_bytes().to_vec();
        frame.extend_from_slice(payload);
        frame
    }

    fn binary_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
        let mut body = vec![opcode];
        body.extend_from_slice(payload);
        let mut frame = (body.len() as u32).to_be_bytes().to_vec();
        frame.extend_from_slice(&body);
        frame
    }

    fn shared_output() -> SharedIo<Vec<u8>> {
        SharedIo::new(Vec::new())
    }

    fn output_bytes(output: &SharedIo<Vec<u8>>) -> Vec<u8> {
        output.lock().clone()
    }

    fn run_loop_response(input: Vec<u8>) -> Vec<u8> {
        let output = shared_output();
        run_compute_loop(SharedIo::new(Cursor::new(input)), output.clone()).unwrap();
        output_bytes(&output)
    }

    fn load_frame(artifact: &[u8]) -> Vec<u8> {
        modus_plugin_execution_protocol::encode_wasm_load(
            artifact,
            DEFAULT_FUEL_LIMIT,
            DEFAULT_MEMORY_LIMIT_BYTES,
            0,
        )
        .unwrap()
    }

    #[test]
    fn stdio_hostcall_channel_round_trips_framed_request_and_response() {
        let response = encode_wasm_hostcall_response(&WasmHostcallResponse::Allowed {
            sequence: 1,
            data: vec![1, 2, 3],
        })
        .unwrap();
        let input = SharedIo::new(Cursor::new(response));
        let output = SharedIo::new(Vec::new());
        let mut channel = StdioHostcallChannel {
            input,
            output: output.clone(),
            next_sequence: 0,
        };
        assert_eq!(channel.fs_read("/tmp/x").unwrap(), vec![1, 2, 3]);
        let written = output.lock().clone();
        let request = decode_wasm_hostcall_request(&written).unwrap();
        assert_eq!(request.sequence, 1);
        assert_eq!(request.capability, "fs-read");
        assert_eq!(request.path, "/tmp/x");
    }

    #[test]
    fn malformed_wasm_fails_compile_without_executing() {
        let input = load_frame(b"not-webassembly");
        let output = run_loop_response(input);
        let frame = read_bounded_wasm_frame(&mut Cursor::new(output)).unwrap();
        let result = modus_plugin_execution_protocol::decode_wasm_load_result(&frame).unwrap();
        assert!(matches!(result, WasmLoadResult::CompileFailed { .. }));
    }

    #[test]
    fn failed_load_does_not_enable_fs_read_for_previous_module() {
        let artifact = include_bytes!("../../plugin-execution-supervisor/fixtures/fs_read.wasm");
        let invoke = modus_plugin_execution_protocol::encode_wasm_invoke(&WasmInvokeRequest {
            function: "read_inside".into(),
            args: Vec::new(),
        })
        .unwrap();
        let mut input = Vec::new();
        input.extend_from_slice(&load_frame(artifact));
        input.extend_from_slice(&invoke);
        input.extend_from_slice(
            &modus_plugin_execution_protocol::encode_wasm_load(
                b"not-webassembly",
                DEFAULT_FUEL_LIMIT,
                DEFAULT_MEMORY_LIMIT_BYTES,
                WASM_CAPABILITY_FS_READ,
            )
            .unwrap(),
        );
        input.extend_from_slice(&invoke);

        let output = run_loop_response(input);
        let mut cursor = Cursor::new(output);
        for _ in 0..3 {
            read_bounded_wasm_frame(&mut cursor).unwrap();
        }
        let final_frame = read_bounded_wasm_frame(&mut cursor).unwrap();
        let result =
            modus_plugin_execution_protocol::decode_wasm_invoke_result(&final_frame).unwrap();
        let WasmInvokeResult::Failed { error, .. } = result else {
            panic!("failed load enabled fs_read for the previous module");
        };
        assert!(error.contains("unknown import"), "{error}");
    }

    #[test]
    fn oversized_wasm_artifact_is_rejected_inside_worker() {
        let mut oversized = Vec::with_capacity(MAX_WASM_ARTIFACT_BYTES + 25);
        oversized.extend_from_slice(&DEFAULT_FUEL_LIMIT.to_le_bytes());
        oversized.extend_from_slice(&(DEFAULT_MEMORY_LIMIT_BYTES as u64).to_le_bytes());
        oversized.extend_from_slice(&0u64.to_le_bytes());
        oversized.extend_from_slice(&vec![0; MAX_WASM_ARTIFACT_BYTES + 1]);
        let output = run_loop_response(binary_frame(WASM_HOST_LOAD_OPCODE, &oversized));
        let frame = read_bounded_wasm_frame(&mut Cursor::new(output)).unwrap();
        let result = modus_plugin_execution_protocol::decode_wasm_load_result(&frame).unwrap();
        match result {
            WasmLoadResult::CompileFailed { error, .. } => {
                assert_eq!(error, "artifact too large")
            }
            WasmLoadResult::Compiled { .. } => panic!("oversized artifact compiled"),
        }
    }

    #[test]
    fn unknown_wasm_opcode_fails_closed() {
        let output = shared_output();
        assert_eq!(
            run_compute_loop(
                SharedIo::new(Cursor::new(binary_frame(99, b"x"))),
                output.clone(),
            ),
            Err(ProtocolError::InvalidJson)
        );
        assert!(output_bytes(&output).is_empty());
    }

    #[test]
    fn wasm_frame_length_is_bounded() {
        let mut oversized = (u32::try_from(MAX_WASM_FRAME_BYTES).unwrap())
            .to_be_bytes()
            .to_vec();
        oversized.resize(8, 0);
        assert_eq!(
            read_bounded_wasm_frame(&mut Cursor::new(oversized)),
            Err(ProtocolError::FrameTooLarge)
        );
    }

    #[test]
    fn bootstrap_emits_host_challenged_hello_and_accepts_only_ready() {
        let ready = modus_plugin_execution_protocol::encode_worker_bootstrap_ready().unwrap();
        let output = shared_output();
        run_bootstrap(SharedIo::new(Cursor::new(ready)), output.clone(), CHALLENGE).unwrap();
        validate_worker_bootstrap_hello(&output_bytes(&output), CHALLENGE).unwrap();
    }

    #[test]
    fn bootstrap_rejects_execution_frames_and_oversized_input() {
        let execute = framed(
            br#"{"type":"execute","protocol_version":3,"sequence":1,"capability":"plugin.transform","payload":{"artifact":"synthetic"}}"#,
        );
        assert_eq!(
            run_bootstrap(
                SharedIo::new(Cursor::new(execute)),
                shared_output(),
                CHALLENGE,
            ),
            Err(ProtocolError::InvalidJson)
        );

        let mut oversized = (u32::MAX).to_be_bytes().to_vec();
        oversized.resize(8, 0);
        assert_eq!(
            run_bootstrap(
                SharedIo::new(Cursor::new(oversized)),
                shared_output(),
                CHALLENGE,
            ),
            Err(ProtocolError::FrameTooLarge)
        );
    }

    #[test]
    fn bootstrap_requires_a_host_supplied_valid_challenge() {
        let ready = modus_plugin_execution_protocol::encode_worker_bootstrap_ready().unwrap();
        assert!(
            run_bootstrap(
                SharedIo::new(Cursor::new(ready)),
                shared_output(),
                "invalid",
            )
            .is_err()
        );
    }

    #[test]
    fn eof_after_hello_is_a_cancelled_bootstrap_and_sends_no_ready() {
        let output = shared_output();
        assert_eq!(
            run_bootstrap(
                SharedIo::new(Cursor::new(Vec::<u8>::new())),
                output.clone(),
                CHALLENGE,
            ),
            Err(ProtocolError::IoFailure(io::ErrorKind::UnexpectedEof))
        );
        validate_worker_bootstrap_hello(&output_bytes(&output), CHALLENGE).unwrap();
        assert_eq!(
            decode_worker_bootstrap_ready(&output_bytes(&output)),
            Err(ProtocolError::InvalidJson)
        );
    }
}
