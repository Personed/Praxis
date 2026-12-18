//! Reverse-RPC operation adapter for the live terminal service.
//!
//! This module only translates wire JSON into typed terminal operations. It is
//! still unrouted until the Tauri terminal plugin starts the reverse server and
//! Node-side tools are switched to the client.

use crate::service::TerminalLifecycleEventsInput;
use crate::{TerminalReadInput, TerminalRunInput, TerminalService, TerminalServiceError};
use modus_reverse_rpc::{ReverseRpcError, ReverseRpcHandler};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TerminalWriteParams {
    terminal_id: String,
    data: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TerminalIdParams {
    terminal_id: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TerminalSummarizeParams {
    session_id: Option<String>,
    workspace_id: Option<String>,
}

fn invalid_params(error: serde_json::Error) -> ReverseRpcError {
    ReverseRpcError::named(
        "Error",
        format!("invalid terminal operation params: {error}"),
    )
}

fn service_error(error: TerminalServiceError) -> ReverseRpcError {
    ReverseRpcError::named(error.name(), error.to_string())
}

/// Handler implementing the reverse operations used by Node's terminal tools:
/// `terminal.run`, `terminal.read`, `terminal.list`, `terminal.render`,
/// `terminal.write` and `terminal.kill`.
/// Starts the loopback reverse-RPC endpoint for an already-owned live service.
/// The caller chooses when to expose the resulting port/token to the Node
/// sidecar; this function itself only binds the transport.
pub fn start_terminal_reverse_rpc(
    service: Arc<TerminalService>,
    token: impl Into<String>,
) -> std::io::Result<modus_reverse_rpc::ReverseRpcServer> {
    modus_reverse_rpc::ReverseRpcServer::start(
        std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, 0)),
        token,
        terminal_reverse_rpc_handler(service),
    )
}

pub fn terminal_reverse_rpc_handler(service: Arc<TerminalService>) -> ReverseRpcHandler {
    Arc::new(move |operation, params, cancellation| {
        let cancelled = || cancellation.is_cancelled();
        match operation {
            "terminal.run" => {
                let input: TerminalRunInput =
                    serde_json::from_value(params).map_err(invalid_params)?;
                let result = service
                    .run_agent_command(&input, Some(&cancelled))
                    .map_err(service_error)?;
                serde_json::to_value(result)
                    .map_err(|error| ReverseRpcError::message(error.to_string()))
            }
            "terminal.read" => {
                let input: TerminalReadInput =
                    serde_json::from_value(params).map_err(invalid_params)?;
                let result = service
                    .read_terminal(&input, Some(&cancelled))
                    .map_err(service_error)?;
                serde_json::to_value(result)
                    .map_err(|error| ReverseRpcError::message(error.to_string()))
            }
            "terminal.list" => serde_json::to_value(service.list())
                .map_err(|error| ReverseRpcError::message(error.to_string())),
            "terminal.summarize" => {
                let input: TerminalSummarizeParams =
                    serde_json::from_value(params).map_err(invalid_params)?;
                Ok(Value::String(service.summarize(
                    input.session_id.as_deref(),
                    input.workspace_id.as_deref(),
                )))
            }
            "terminal.lifecycle_events" => {
                let input: TerminalLifecycleEventsInput =
                    serde_json::from_value(params).map_err(invalid_params)?;
                let result = service
                    .lifecycle_events(&input, Some(&cancelled))
                    .map_err(service_error)?;
                serde_json::to_value(result)
                    .map_err(|error| ReverseRpcError::message(error.to_string()))
            }
            "terminal.render" => {
                let input: TerminalIdParams =
                    serde_json::from_value(params).map_err(invalid_params)?;
                Ok(service
                    .transcript(&input.terminal_id)
                    .map(Value::String)
                    .unwrap_or(Value::Null))
            }
            "terminal.write" => {
                let input: TerminalWriteParams =
                    serde_json::from_value(params).map_err(invalid_params)?;
                service
                    .write(&input.terminal_id, &input.data)
                    .map_err(service_error)?;
                Ok(Value::Null)
            }
            "terminal.kill" => {
                let input: TerminalIdParams =
                    serde_json::from_value(params).map_err(invalid_params)?;
                Ok(Value::Bool(
                    service.kill(&input.terminal_id).map_err(service_error)?,
                ))
            }
            _ => Err(ReverseRpcError::named(
                "Error",
                format!("unknown terminal reverse operation: {operation}"),
            )),
        }
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::PtyHost;
    use modus_reverse_rpc::CancellationToken;
    use modus_terminal_core::contracts::TerminalOrigin;
    use modus_terminal_core::host_protocol::{OrderedEnv, TerminalSpawnInput};
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn idle_host() -> std::path::PathBuf {
        // Parallel tests must not rewrite a script another PTY is executing.
        static NEXT_SCRIPT: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "modus-reverse-terminal-host-{}-{}.sh",
            std::process::id(),
            NEXT_SCRIPT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::write(
            &path,
            "#!/bin/sh\nwhile IFS= read -r line; do\n  case \"$line\" in\n    *'\"type\":\"shutdown\"'*) exit 0 ;;\n  esac\ndone\n",
        )
        .unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).unwrap();
        path
    }

    fn write_host() -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "modus-reverse-terminal-write-host-{}.sh",
            std::process::id()
        ));
        fs::write(
            &path,
            r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"type":"write"'*) printf '%s\n' '{"type":"data","id":"t","data":"echo TERM_CONTEXT_MARKER_741\r\nTERM_CONTEXT_MARKER_741\r\n"}' ;;
    *'"type":"shutdown"'*) exit 0 ;;
  esac
done
"#,
        )
        .unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).unwrap();
        path
    }

    #[test]
    fn render_returns_live_transcript_without_width_reflow() {
        let service = Arc::new(TerminalService::start(
            PtyHost::spawn(write_host()).unwrap(),
            "/",
            OrderedEnv::default(),
            None,
        ));
        service
            .spawn_terminal(
                "t",
                &TerminalSpawnInput {
                    workspace_id: "w".into(),
                    cwd: "/".into(),
                    shell: "/bin/sh".into(),
                    cols: 20,
                    rows: 8,
                    origin: TerminalOrigin::User,
                    command: None,
                    title: None,
                    session_id: None,
                    run_id: None,
                    args: None,
                },
            )
            .unwrap();
        service.write("t", "x").unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while !service
            .transcript("t")
            .is_some_and(|text| text.contains("TERM_CONTEXT_MARKER_741"))
        {
            assert!(
                std::time::Instant::now() < deadline,
                "terminal output did not arrive"
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let handler = terminal_reverse_rpc_handler(Arc::clone(&service));
        let rendered = handler(
            "terminal.render",
            serde_json::json!({ "terminalId": "t" }),
            CancellationToken::default(),
        )
        .unwrap();
        let text = rendered.as_str().unwrap();
        assert!(text.contains("echo TERM_CONTEXT_MARKER_741\nTERM_CONTEXT_MARKER_741\n"));
        drop(handler);
        Arc::try_unwrap(service).ok().unwrap().shutdown();
    }

    #[test]
    fn lazy_reverse_passive_operations_do_not_start_and_run_uses_same_service() {
        let starts = Arc::new(AtomicU64::new(0));
        let host_path = idle_host();
        let service = Arc::new(TerminalService::start_lazy(
            {
                let starts = Arc::clone(&starts);
                move || {
                    starts.fetch_add(1, Ordering::Relaxed);
                    PtyHost::spawn(&host_path)
                }
            },
            "/",
            OrderedEnv::default(),
            None,
        ));
        let handler = terminal_reverse_rpc_handler(Arc::clone(&service));

        assert_eq!(
            handler("terminal.list", Value::Null, CancellationToken::default()).unwrap(),
            Value::Array(Vec::new())
        );
        assert_eq!(
            handler(
                "terminal.lifecycle_events",
                serde_json::json!({ "timeoutMs": 0 }),
                CancellationToken::default()
            )
            .unwrap(),
            serde_json::json!({ "generation": 0, "changed": false })
        );
        assert_eq!(starts.load(Ordering::Relaxed), 0);

        let run = handler(
            "terminal.run",
            serde_json::json!({
                "workspaceId": "w",
                "cwd": "/",
                "command": "true",
                "background": false,
                "sessionId": "s",
                "yieldMs": 250
            }),
            CancellationToken::default(),
        )
        .unwrap();
        assert_eq!(starts.load(Ordering::Relaxed), 1);
        let terminal_id = run["terminalId"].as_str().unwrap().to_string();
        let listed = handler("terminal.list", Value::Null, CancellationToken::default()).unwrap();
        assert_eq!(listed[0]["id"], Value::String(terminal_id));

        drop(handler);
        Arc::try_unwrap(service).ok().unwrap().shutdown();
    }

    #[test]
    fn lists_empty_terminal_state_and_rejects_unknown_operations() {
        let service = Arc::new(TerminalService::start(
            PtyHost::spawn(idle_host()).unwrap(),
            "/",
            OrderedEnv::default(),
            None,
        ));
        let handler = terminal_reverse_rpc_handler(Arc::clone(&service));
        assert_eq!(
            handler("terminal.list", Value::Null, CancellationToken::default()).unwrap(),
            Value::Array(Vec::new())
        );
        assert_eq!(
            handler(
                "terminal.lifecycle_events",
                serde_json::json!({ "timeoutMs": 0 }),
                CancellationToken::default()
            )
            .unwrap(),
            serde_json::json!({ "generation": 0, "changed": false })
        );
        assert_eq!(
            handler(
                "terminal.summarize",
                serde_json::json!({ "sessionId": "s", "workspaceId": "w" }),
                CancellationToken::default()
            )
            .unwrap(),
            Value::String(String::new())
        );
        assert_eq!(
            handler(
                "terminal.render",
                serde_json::json!({ "terminalId": "missing" }),
                CancellationToken::default()
            )
            .unwrap(),
            Value::Null
        );
        assert_eq!(
            handler(
                "terminal.kill",
                serde_json::json!({ "terminalId": "missing" }),
                CancellationToken::default()
            )
            .unwrap(),
            Value::Bool(false)
        );
        assert!(
            handler(
                "terminal.unknown",
                Value::Null,
                CancellationToken::default()
            )
            .is_err()
        );
        drop(handler);
        Arc::try_unwrap(service).ok().unwrap().shutdown();
    }
}
