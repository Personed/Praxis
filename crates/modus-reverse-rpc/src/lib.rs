//! Local reverse-RPC transport used when Node-side compatibility code must ask
//! the Rust/Tauri host to perform an operation it now owns.
//!
//! The framing is deliberately small and symmetric: newline-delimited JSON on a
//! loopback TCP socket. Each persistent connection may multiplex independent
//! invocations by id; a `cancel` frame or client disconnect cancels that
//! connection's in-flight work. This keeps ordering and cancellation explicit
//! without routing reverse control through renderer IPC.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientFrame {
    Invoke {
        id: String,
        token: String,
        operation: String,
        #[serde(default)]
        params: Value,
    },
    Cancel {
        id: String,
    },
}

impl ClientFrame {
    pub fn to_line(&self) -> String {
        let mut line = serde_json::to_string(self).expect("client frame serialization");
        line.push('\n');
        line
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReverseRpcError {
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

impl ReverseRpcError {
    pub fn message(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            name: None,
        }
    }

    pub fn named(name: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            name: Some(name.into()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerFrame {
    Result { id: String, value: Value },
    Error { id: String, error: ReverseRpcError },
}

impl ServerFrame {
    pub fn to_line(&self) -> String {
        let mut line = serde_json::to_string(self).expect("server frame serialization");
        line.push('\n');
        line
    }
}

#[derive(Clone, Default)]
pub struct CancellationToken {
    cancelled: Arc<AtomicBool>,
}

impl CancellationToken {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

pub type ReverseRpcResult = Result<Value, ReverseRpcError>;
pub type ReverseRpcHandler =
    Arc<dyn Fn(&str, Value, CancellationToken) -> ReverseRpcResult + Send + Sync>;

fn lock<'a, T>(mutex: &'a Mutex<T>) -> MutexGuard<'a, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Loopback reverse-RPC server. `start` binds before returning, so `addr` is
/// immediately connectable; worker threads are detached per invocation.
pub struct ReverseRpcServer {
    addr: SocketAddr,
    shutdown: Arc<AtomicBool>,
    accept_thread: Option<JoinHandle<()>>,
}

impl ReverseRpcServer {
    pub fn start(
        bind: SocketAddr,
        token: impl Into<String>,
        handler: ReverseRpcHandler,
    ) -> std::io::Result<Self> {
        let listener = TcpListener::bind(bind)?;
        let addr = listener.local_addr()?;
        let shutdown = Arc::new(AtomicBool::new(false));
        let server_shutdown = shutdown.clone();
        let token = token.into();
        let accept_thread = thread::spawn(move || {
            for stream in listener.incoming() {
                if server_shutdown.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = stream else {
                    if server_shutdown.load(Ordering::SeqCst) {
                        break;
                    }
                    continue;
                };
                let token = token.clone();
                let handler = handler.clone();
                thread::spawn(move || handle_connection(stream, token, handler));
            }
        });
        Ok(Self {
            addr,
            shutdown,
            accept_thread: Some(accept_thread),
        })
    }

    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    pub fn shutdown(mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        // Wake the blocking accept loop; the wake-up connection is rejected by
        // the shutdown check before a worker can observe a partial frame.
        let _ = TcpStream::connect(self.addr);
        if let Some(thread) = self.accept_thread.take() {
            let _ = thread.join();
        }
    }
}

fn write_frame(writer: &Mutex<TcpStream>, frame: &ServerFrame) {
    let line = frame.to_line();
    let mut writer = lock(writer);
    let _ = writer.write_all(line.as_bytes());
    let _ = writer.flush();
}

fn handle_connection(stream: TcpStream, token: String, handler: ReverseRpcHandler) {
    let _ = stream.set_nodelay(true);
    let Ok(writer_stream) = stream.try_clone() else {
        return;
    };
    let writer = Arc::new(Mutex::new(writer_stream));
    let pending: Arc<Mutex<HashMap<String, CancellationToken>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let mut lines = BufReader::new(stream).lines();

    while let Some(Ok(line)) = lines.next() {
        if line.trim().is_empty() {
            continue;
        }
        let frame = match serde_json::from_str::<ClientFrame>(&line) {
            Ok(frame) => frame,
            Err(error) => {
                write_frame(
                    &writer,
                    &ServerFrame::Error {
                        id: String::new(),
                        error: ReverseRpcError::named(
                            "ProtocolError",
                            format!("invalid reverse RPC frame: {error}"),
                        ),
                    },
                );
                continue;
            }
        };
        match frame {
            ClientFrame::Cancel { id } => {
                if let Some(cancellation) = lock(&pending).get(&id).cloned() {
                    cancellation.cancel();
                }
            }
            ClientFrame::Invoke {
                id,
                token: supplied_token,
                operation,
                params,
            } => {
                if supplied_token != token {
                    write_frame(
                        &writer,
                        &ServerFrame::Error {
                            id,
                            error: ReverseRpcError::named(
                                "Unauthorized",
                                "invalid reverse RPC token",
                            ),
                        },
                    );
                    continue;
                }
                let cancellation = CancellationToken::default();
                lock(&pending).insert(id.clone(), cancellation.clone());
                let writer = writer.clone();
                let pending = pending.clone();
                let handler = handler.clone();
                thread::spawn(move || {
                    let response = match handler(&operation, params, cancellation) {
                        Ok(value) => ServerFrame::Result {
                            id: id.clone(),
                            value,
                        },
                        Err(error) => ServerFrame::Error {
                            id: id.clone(),
                            error,
                        },
                    };
                    lock(&pending).remove(&id);
                    write_frame(&writer, &response);
                });
            }
        }
    }

    for (_, cancellation) in lock(&pending).drain() {
        cancellation.cancel();
    }
    let _ = lock(&writer).shutdown(Shutdown::Both);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::BufWriter;
    use std::time::Duration;

    fn read_frame(reader: &mut BufReader<TcpStream>) -> ServerFrame {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }

    fn invoke(id: &str, token: &str, operation: &str, params: Value) -> String {
        ClientFrame::Invoke {
            id: id.into(),
            token: token.into(),
            operation: operation.into(),
            params,
        }
        .to_line()
    }

    #[test]
    fn multiplexes_results_by_id() {
        let handler: ReverseRpcHandler = Arc::new(|operation, params, _| {
            assert_eq!(operation, "echo");
            if params.get("delay").and_then(Value::as_u64) == Some(30) {
                thread::sleep(Duration::from_millis(30));
            }
            Ok(params)
        });
        let server =
            ReverseRpcServer::start("127.0.0.1:0".parse().unwrap(), "secret", handler).unwrap();
        let stream = TcpStream::connect(server.addr()).unwrap();
        let mut writer = BufWriter::new(stream.try_clone().unwrap());
        let mut reader = BufReader::new(stream);
        writer
            .write_all(invoke("slow", "secret", "echo", serde_json::json!({"delay":30})).as_bytes())
            .unwrap();
        writer
            .write_all(invoke("fast", "secret", "echo", serde_json::json!({"value":1})).as_bytes())
            .unwrap();
        writer.flush().unwrap();

        let first = read_frame(&mut reader);
        let second = read_frame(&mut reader);
        assert!(matches!(first, ServerFrame::Result { ref id, .. } if id == "fast"));
        assert!(matches!(second, ServerFrame::Result { ref id, .. } if id == "slow"));
        server.shutdown();
    }

    #[test]
    fn rejects_bad_tokens_and_cancels_work() {
        let handler: ReverseRpcHandler = Arc::new(|operation, _, cancellation| {
            assert_eq!(operation, "wait");
            for _ in 0..200 {
                if cancellation.is_cancelled() {
                    return Err(ReverseRpcError::named("AbortError", "cancelled"));
                }
                thread::sleep(Duration::from_millis(5));
            }
            Ok(Value::Null)
        });
        let server =
            ReverseRpcServer::start("127.0.0.1:0".parse().unwrap(), "secret", handler).unwrap();
        let stream = TcpStream::connect(server.addr()).unwrap();
        let mut writer = BufWriter::new(stream.try_clone().unwrap());
        let mut reader = BufReader::new(stream);
        writer
            .write_all(invoke("bad", "wrong", "wait", Value::Null).as_bytes())
            .unwrap();
        writer
            .write_all(invoke("job", "secret", "wait", Value::Null).as_bytes())
            .unwrap();
        writer
            .write_all(
                ClientFrame::Cancel { id: "job".into() }
                    .to_line()
                    .as_bytes(),
            )
            .unwrap();
        writer.flush().unwrap();

        let first = read_frame(&mut reader);
        let second = read_frame(&mut reader);
        assert!(
            matches!(first, ServerFrame::Error { ref id, ref error } if id == "bad" && error.name.as_deref() == Some("Unauthorized"))
        );
        assert!(
            matches!(second, ServerFrame::Error { ref id, ref error } if id == "job" && error.name.as_deref() == Some("AbortError"))
        );
        server.shutdown();
    }
}
