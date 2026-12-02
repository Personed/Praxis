//! Blocking client for the sidecar loopback WebSocket RPC
//! (`{type:"invoke",id,channel,args}` -> `{type:"result"|"error",id,...}`).
//! Lets Rust plugins delegate to TypeScript runtimes that still own live state.

use modus_plugin_core::{PluginError, Result as PluginResult};
use serde_json::Value;
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::sync::{OnceLock, mpsc};
use std::thread;
use std::time::Duration;
use tungstenite::{Message, client::IntoClientRequest};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const IO_TIMEOUT: Duration = Duration::from_secs(30);
const FIRST_REQUEST_ID: u64 = 1;

struct Endpoint {
  port: u16,
  token: String,
}

static ENDPOINT: OnceLock<Endpoint> = OnceLock::new();

pub fn configure(port: u16, token: String) {
  let _ = ENDPOINT.set(Endpoint { port, token });
}

fn unavailable() -> PluginError {
  PluginError::execution("The Praxis background service is unavailable.")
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

struct OrderedJob {
  channel: String,
  args: Vec<Value>,
  response: mpsc::Sender<PluginResult<Value>>,
}

/// Receiving half of a queued sidecar invocation.
pub struct OrderedResponse {
  receiver: mpsc::Receiver<PluginResult<Value>>,
}

impl OrderedResponse {
  pub fn wait(self) -> PluginResult<Value> {
    self.receiver.recv().map_err(|_| unavailable())?
  }
}

static ORDERED_SENDER: OnceLock<mpsc::Sender<OrderedJob>> = OnceLock::new();

/// Enqueues an invocation on the plugin host's ordered sidecar connection.
/// Queueing is synchronous so rapid renderer calls retain their dispatch order;
/// waiting on [`OrderedResponse`] can then be moved to a blocking thread.
pub fn enqueue_ordered(channel: &str, args: Vec<Value>) -> PluginResult<OrderedResponse> {
  let endpoint = ENDPOINT.get().ok_or_else(unavailable)?;
  let port = endpoint.port;
  let token = endpoint.token.clone();
  let sender = ORDERED_SENDER.get_or_init(|| ordered_sender(port, token));
  enqueue_with_sender(sender, channel, args)
}

fn enqueue_with_sender(
  sender: &mpsc::Sender<OrderedJob>,
  channel: &str,
  args: Vec<Value>,
) -> PluginResult<OrderedResponse> {
  let (response, receiver) = mpsc::channel();
  sender
    .send(OrderedJob {
      channel: channel.to_string(),
      args,
      response,
    })
    .map_err(|_| unavailable())?;
  Ok(OrderedResponse { receiver })
}

fn ordered_sender(port: u16, token: String) -> mpsc::Sender<OrderedJob> {
  let (sender, receiver) = mpsc::channel();
  thread::spawn(move || ordered_worker(receiver, port, token));
  sender
}

fn ordered_worker(receiver: mpsc::Receiver<OrderedJob>, port: u16, token: String) {
  let mut socket = None;
  let mut request_id = FIRST_REQUEST_ID;
  while let Ok(job) = receiver.recv() {
    if socket.is_none() {
      socket = connect_socket(port, &token).ok();
    }
    let outcome = if let Some(active) = socket.as_mut() {
      let (outcome, reusable) = invoke_on_socket(active, request_id, &job.channel, job.args);
      if !reusable {
        socket = None;
      }
      outcome
    } else {
      Err(unavailable())
    };
    request_id = request_id.wrapping_add(1).max(FIRST_REQUEST_ID);
    let _ = job.response.send(outcome);
  }
}

/// Runs blocking work (sidecar round trips, SQLite) off the async runtime's worker threads.
pub async fn run_blocking<T: Send + 'static>(
  operation: impl FnOnce() -> PluginResult<T> + Send + 'static,
) -> PluginResult<T> {
  tauri::async_runtime::spawn_blocking(operation)
    .await
    .map_err(|_| PluginError::execution("The Praxis background task failed."))?
}

fn invoke_at(port: u16, token: &str, channel: &str, args: Vec<Value>) -> PluginResult<Value> {
  let mut socket = connect_socket(port, token)?;
  let (outcome, _) = invoke_on_socket(&mut socket, FIRST_REQUEST_ID, channel, args);
  let _ = socket.close(None);
  outcome
}

fn connect_socket(port: u16, token: &str) -> PluginResult<tungstenite::WebSocket<TcpStream>> {
  connect_socket_mode(port, token, false, &[], Some(IO_TIMEOUT))
}

/// Event-enabled loopback socket for Rust-owned shadow consumers. Unlike RPC
/// sockets it must be read continuously; leaving it idle would buffer every
/// sidecar broadcast in the server.
pub(crate) fn connect_event_socket(
  port: u16,
  token: &str,
  channels: &[&str],
) -> PluginResult<tungstenite::WebSocket<TcpStream>> {
  connect_socket_mode(port, token, true, channels, None)
}

fn socket_url(port: u16, token: &str, events: bool, channels: &[&str]) -> String {
  let events_query = if events { "" } else { "&events=0" };
  let channels_query = if events && !channels.is_empty() {
    format!("&channels={}", channels.join(","))
  } else {
    String::new()
  };
  format!("ws://127.0.0.1:{port}/?token={token}{events_query}{channels_query}")
}

fn connect_socket_mode(
  port: u16,
  token: &str,
  events: bool,
  channels: &[&str],
  io_timeout: Option<Duration>,
) -> PluginResult<tungstenite::WebSocket<TcpStream>> {
  let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
  let stream = TcpStream::connect_timeout(&address, CONNECT_TIMEOUT).map_err(|_| unavailable())?;
  stream.set_read_timeout(io_timeout).map_err(|_| unavailable())?;
  stream.set_write_timeout(io_timeout).map_err(|_| unavailable())?;
  let _ = stream.set_nodelay(true);
  // Errors are mapped to a fixed message so the token never reaches logs or the renderer.
  let request = socket_url(port, token, events, channels)
    .into_client_request()
    .map_err(|_| unavailable())?;
  let (socket, _) = tungstenite::client(request, stream).map_err(|_| unavailable())?;
  Ok(socket)
}

fn invoke_on_socket(
  socket: &mut tungstenite::WebSocket<TcpStream>,
  request_id: u64,
  channel: &str,
  args: Vec<Value>,
) -> (PluginResult<Value>, bool) {
  let message = serde_json::json!({ "type": "invoke", "id": request_id, "channel": channel, "args": args });
  if socket.send(Message::text(message.to_string())).is_err() {
    return (Err(unavailable()), false);
  }
  loop {
    let frame = match socket.read() {
      Ok(frame) => frame,
      Err(_) => return (Err(unavailable()), false),
    };
    let text = match frame {
      Message::Text(text) => text.to_string(),
      Message::Binary(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
      Message::Close(_) => return (Err(unavailable()), false),
      _ => continue,
    };
    if let Some(outcome) = response_outcome(&text, request_id) {
      return (outcome, true);
    }
  }
}

/// Returns the outcome for this client's request; broadcast events and unrelated frames yield `None`.
fn response_outcome(text: &str, request_id: u64) -> Option<PluginResult<Value>> {
  let message = serde_json::from_str::<Value>(text).ok()?;
  if message.get("id").and_then(Value::as_u64) != Some(request_id) {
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
      assert_eq!(error.to_string(), "The Praxis background service is unavailable.");
    }
  }

  #[test]
  fn rpc_sockets_opt_out_of_events_and_event_sockets_do_not() {
    assert!(socket_url(1234, "token", false, &[]).ends_with("/?token=token&events=0"));
    assert!(socket_url(1234, "token", true, &[]).ends_with("/?token=token"));
    assert!(
      socket_url(1234, "token", true, &["terminal:event"])
        .ends_with("/?token=token&channels=terminal:event")
    );
  }

  #[test]
  fn maps_results_errors_and_ignores_events() {
    assert!(response_outcome(r#"{"type":"event","channel":"automation:event","args":[]}"#, FIRST_REQUEST_ID).is_none());
    assert!(response_outcome(r#"{"type":"result","id":2,"value":1}"#, FIRST_REQUEST_ID).is_none());
    assert_eq!(response_outcome(r#"{"type":"result","id":1}"#, FIRST_REQUEST_ID).unwrap().unwrap(), Value::Null);
    assert_eq!(response_outcome(r#"{"type":"result","id":1,"value":{"a":1}}"#, FIRST_REQUEST_ID).unwrap().unwrap()["a"], 1);
    let error = response_outcome(r#"{"type":"error","id":1,"error":"Automation not found."}"#, FIRST_REQUEST_ID)
      .unwrap()
      .unwrap_err();
    assert!(error.to_string().contains("Automation not found."));
  }

  #[test]
  fn ordered_client_reuses_one_connection_and_processes_requests_in_order() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
      let (stream, _) = listener.accept().unwrap();
      let mut socket = tungstenite::accept(stream).unwrap();
      let first: Value = serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
      assert_eq!(first["id"], 1);
      assert_eq!(first["channel"], "terminal:write");
      socket.send(Message::text(r#"{"type":"result","id":1}"#)).unwrap();
      let second: Value = serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
      assert_eq!(second["id"], 2);
      assert_eq!(second["channel"], "terminal:resize");
      socket.send(Message::text(r#"{"type":"result","id":2,"value":{"ok":true}}"#)).unwrap();
    });

    let sender = ordered_sender(port, "secret-token".to_string());
    let first = enqueue_with_sender(&sender, "terminal:write", Vec::new()).unwrap();
    let second = enqueue_with_sender(&sender, "terminal:resize", Vec::new()).unwrap();
    assert_eq!(first.wait().unwrap(), Value::Null);
    assert_eq!(second.wait().unwrap()["ok"], true);
    drop(sender);
    server.join().unwrap();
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
