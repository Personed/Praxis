//! Bundled, inert worker bootstrap endpoint.
//!
//! This binary only proves that the expected packaged process can complete the
//! bounded protocol handshake. It accepts no artifact data and exits after the
//! host's `ready` frame. It does not execute plugins or claim OS isolation.

use std::io::{self, Read, Write};

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod linux_lockdown;
pub mod wasm_runtime;

use modus_plugin_execution_protocol::{
    MAX_IPC_FRAME_BYTES, MAX_WASM_ARTIFACT_BYTES, MAX_WASM_FRAME_BYTES, PROTOCOL_VERSION,
    ProtocolError, WASM_HOST_INVOKE_OPCODE, WASM_HOST_LOAD_OPCODE, WasmInvokeRequest,
    WasmInvokeResult, WasmLoadResult, WasmOperationTelemetry, WorkerFrame, decode_binary_frame,
    decode_worker_bootstrap_ready, encode_wasm_invoke_result, encode_wasm_load_result,
    encode_worker_frame,
};
use wasm_runtime::{ComputeRuntime, DEFAULT_FUEL_LIMIT, DEFAULT_MEMORY_LIMIT_BYTES};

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

pub fn run_bootstrap<R: Read, W: Write>(
    mut input: R,
    mut output: W,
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
    run_compute_loop(input, output)
}

#[cfg(target_os = "linux")]
fn probe_seccomp_negative_syscall() {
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

fn run_compute_loop<R: Read, W: Write>(mut input: R, mut output: W) -> Result<(), ProtocolError> {
    let mut runtime = ComputeRuntime::new(DEFAULT_FUEL_LIMIT, DEFAULT_MEMORY_LIMIT_BYTES)
        .map_err(|_| ProtocolError::InvalidState)?;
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
                let telemetry = operation_telemetry(&runtime);
                let result = if payload.len() > MAX_WASM_ARTIFACT_BYTES {
                    WasmLoadResult::CompileFailed {
                        error: "artifact too large".to_owned(),
                        telemetry,
                    }
                } else {
                    match runtime.load(payload) {
                        Ok(()) => WasmLoadResult::Compiled { telemetry },
                        Err(error) => WasmLoadResult::CompileFailed { error, telemetry },
                    }
                };
                write_frame(&mut output, encode_wasm_load_result(&result)?)?;
            }
            WASM_HOST_INVOKE_OPCODE => {
                let request: WasmInvokeRequest =
                    serde_json::from_slice(payload).map_err(|_| ProtocolError::InvalidJson)?;
                let telemetry = operation_telemetry(&runtime);
                let result = match runtime.invoke(&request.function, &request.args) {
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

    fn run_loop_response(input: Vec<u8>) -> Vec<u8> {
        let mut output = Vec::new();
        run_compute_loop(Cursor::new(input), &mut output).unwrap();
        output
    }

    #[test]
    fn malformed_wasm_fails_compile_without_executing() {
        let input = modus_plugin_execution_protocol::encode_wasm_load(b"not-webassembly").unwrap();
        let output = run_loop_response(input);
        let frame = read_bounded_wasm_frame(&mut Cursor::new(output)).unwrap();
        let result = modus_plugin_execution_protocol::decode_wasm_load_result(&frame).unwrap();
        assert!(matches!(result, WasmLoadResult::CompileFailed { .. }));
    }

    #[test]
    fn oversized_wasm_artifact_is_rejected_inside_worker() {
        let oversized = vec![0; MAX_WASM_ARTIFACT_BYTES + 1];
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
        let mut output = Vec::new();
        assert_eq!(
            run_compute_loop(Cursor::new(binary_frame(99, b"x")), &mut output),
            Err(ProtocolError::InvalidJson)
        );
        assert!(output.is_empty());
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
        let mut output = Vec::new();
        run_bootstrap(Cursor::new(ready), &mut output, CHALLENGE).unwrap();
        validate_worker_bootstrap_hello(&output, CHALLENGE).unwrap();
    }

    #[test]
    fn bootstrap_rejects_execution_frames_and_oversized_input() {
        let execute = framed(
            br#"{"type":"execute","protocol_version":3,"sequence":1,"capability":"plugin.transform","payload":{"artifact":"synthetic"}}"#,
        );
        let mut output = Vec::new();
        assert_eq!(
            run_bootstrap(Cursor::new(execute), &mut output, CHALLENGE),
            Err(ProtocolError::InvalidJson)
        );

        let mut oversized = (u32::MAX).to_be_bytes().to_vec();
        oversized.resize(8, 0);
        assert_eq!(
            run_bootstrap(Cursor::new(oversized), &mut Vec::new(), CHALLENGE),
            Err(ProtocolError::FrameTooLarge)
        );
    }

    #[test]
    fn bootstrap_requires_a_host_supplied_valid_challenge() {
        let ready = modus_plugin_execution_protocol::encode_worker_bootstrap_ready().unwrap();
        assert!(run_bootstrap(Cursor::new(ready), &mut Vec::new(), "invalid").is_err());
    }

    #[test]
    fn eof_after_hello_is_a_cancelled_bootstrap_and_sends_no_ready() {
        let mut output = Vec::new();
        assert_eq!(
            run_bootstrap(Cursor::new(Vec::<u8>::new()), &mut output, CHALLENGE),
            Err(ProtocolError::IoFailure(io::ErrorKind::UnexpectedEof))
        );
        validate_worker_bootstrap_hello(&output, CHALLENGE).unwrap();
        assert_eq!(
            decode_worker_bootstrap_ready(&output),
            Err(ProtocolError::InvalidJson)
        );
    }
}
