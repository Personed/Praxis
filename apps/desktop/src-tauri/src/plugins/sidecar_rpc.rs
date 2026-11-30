//! Blocking client for the sidecar loopback WebSocket RPC
//! (`{type:"invoke",id,channel,args}` -> `{type:"result"|"error",id,...}`).
//! Lets Rust plugins delegate to TypeScript runtimes that still own live state.

use modus_plugin_core::{PluginError, Result as PluginResult};
use serde_json::Value;
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::sync::OnceLock;
use std::time::Duration;
use tungstenite::{Message, client::IntoClientRequest};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const IO_TIMEOUT: Duration = Duration::from_secs(30);
const REQUEST_ID: u64 = 1;

struct Endpoint {
  port: u16,
  token: String,
}

static ENDPOINT: OnceLock<Endpoint> = OnceLock::new();

pub fn configure(port: u16, token: String) {
  let _ = ENDPOINT.set(Endpoint { port, token });
}

fn unavailable() -> PluginError {
  PluginError::execution("The Modus background service is unavailable.")
}

/// Invokes a sidecar IPC channel over a fresh connection and returns its result
/// (`undefined` maps to `null`). Sidecar handler errors keep their exact message.
pub fn invoke(channel: &str, args: Vec<Value>) -> PluginResult<Value> {
  let endpoint = ENDPOINT.get().ok_or_else(unavailable)?;
  invoke_at(endpoint.port, &endpoint.token, channel, args)
}

/// Non-blocking form of [`invoke`] for async capability futures.
#[allow(dead_code, reason = "shared client API for plugins that delegate a single sidecar call")]
pub async fn invoke_async(channel: String, args: Vec<Value>) -> PluginResult<Value> {
  run_blocking(move || invoke(&channel, args)).await
}

/// Runs blocking work (sidecar round trips, SQLite) off the async runtime's worker threads.
pub async fn run_blocking<T: Send + 'static>(
  operation: impl FnOnce() -> PluginResult<T> + Send + 'static,
) -> PluginResult<T> {
  tauri::async_runtime::spawn_blocking(operation)
    .await
    .map_err(|_| PluginError::execution("The Modus background task failed."))?
}

fn invoke_at(port: u16, token: &str, channel: &str, args: Vec<Value>) -> PluginResult<Value> {
  let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
  let stream = TcpStream::connect_timeout(&address, CONNECT_TIMEOUT).map_err(|_| unavailable())?;
  stream.set_read_timeout(Some(IO_TIMEOUT)).map_err(|_| unavailable())?;
  stream.set_write_timeout(Some(IO_TIMEOUT)).map_err(|_| unavailable())?;
  let _ = stream.set_nodelay(true);
  // Errors are mapped to a fixed message so the token never reaches logs or the renderer.
  let request = format!("ws://127.0.0.1:{port}/?token={token}")
    .into_client_request()
    .map_err(|_| unavailable())?;
  let (mut socket, _) = tungstenite::client(request, stream).map_err(|_| unavailable())?;
  let message = serde_json::json!({ "type": "invoke", "id": REQUEST_ID, "channel": channel, "args": args });
  socket
    .send(Message::text(message.to_string()))
    .map_err(|_| unavailable())?;
  let outcome = loop {
    let frame = socket.read().map_err(|_| unavailable())?;
    let text = match frame {
      Message::Text(text) => text.to_string(),
      Message::Binary(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
      Message::Close(_) => break Err(unavailable()),
      _ => continue,
    };
    if let Some(outcome) = response_outcome(&text) {
      break outcome;
    }
  };
  let _ = socket.close(None);
  outcome
}

/// Returns the outcome for this client's request; broadcast events and unrelated frames yield `None`.
fn response_outcome(text: &str) -> Option<PluginResult<Value>> {
  let message = serde_json::from_str::<Value>(text).ok()?;
  if message.get("id").and_then(Value::as_u64) != Some(REQUEST_ID) {
    return None;
  }
  match message.get("type").and_then(Value::as_str) {
    Some("result") => Some(Ok(message.get("value").cloned().unwrap_or(Value::Null))),
    Some("error") => Some(Err(PluginError::execution(
      message
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("ipc error")
        .to_string(),
    ))),
    _ => None,
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::{Read, Write};
  use std::net::TcpListener;

  #[test]
  fn async_invoke_reports_an_unconfigured_sidecar_without_blocking_the_caller() {
    let result = tauri::async_runtime::block_on(run_blocking(|| Ok(7)));
    assert_eq!(result.unwrap(), 7);
    if ENDPOINT.get().is_none() {
      let error = tauri::async_runtime::block_on(invoke_async("x".to_string(), Vec::new())).unwrap_err();
      assert_eq!(error.to_string(), "The Modus background service is unavailable.");
    }
  }

  #[test]
  fn maps_results_errors_and_ignores_events() {
    assert!(response_outcome(r#"{"type":"event","channel":"automation:event","args":[]}"#).is_none());
    assert!(response_outcome(r#"{"type":"result","id":2,"value":1}"#).is_none());
    assert_eq!(response_outcome(r#"{"type":"result","id":1}"#).unwrap().unwrap(), Value::Null);
    assert_eq!(response_outcome(r#"{"type":"result","id":1,"value":{"a":1}}"#).unwrap().unwrap()["a"], 1);
    let error = response_outcome(r#"{"type":"error","id":1,"error":"Automation not found."}"#)
      .unwrap()
      .unwrap_err();
    assert!(error.to_string().contains("Automation not found."));
  }

  #[test]
  fn round_trips_an_invoke_and_hides_the_token_on_rejection() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
      let (stream, _) = listener.accept().unwrap();
      let mut socket = tungstenite::accept(stream).unwrap();
      let request: Value = serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
      assert_eq!(request["type"], "invoke");
      assert_eq!(request["channel"], "automation:definitions-changed");
      assert_eq!(request["args"], serde_json::json!([]));
      socket
        .send(Message::text(r#"{"type":"event","channel":"automation:event","args":[{"type":"definitions-changed"}]}"#))
        .unwrap();
      socket.send(Message::text(r#"{"type":"result","id":1}"#)).unwrap();
      let (mut rejected, _) = listener.accept().unwrap();
      let mut buffer = [0_u8; 1024];
      let _ = rejected.read(&mut buffer);
      rejected.write_all(b"HTTP/1.1 401 Unauthorized\r\n\r\n").unwrap();
    });

    assert_eq!(invoke_at(port, "secret-token", "automation:definitions-changed", Vec::new()).unwrap(), Value::Null);
    let error = invoke_at(port, "secret-token", "automation:definitions-changed", Vec::new()).unwrap_err();
    assert!(!error.to_string().contains("secret-token"));
    server.join().unwrap();
  }
}
