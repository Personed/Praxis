//! OS keychain bridge for the Node sidecar.
//!
//! The sidecar's safeStorage implementation needs OS-backed secret custody for
//! the AES key that protects at-rest secrets (today: the Composio API key).
//! The keychain itself only lives in the Tauri host process, so the sidecar
//! reaches it through a dedicated reverse-RPC listener with exactly two
//! operations (`get`/`set`) scoped to a single service/account pair — the
//! sidecar never names arbitrary keychain entries.
//!
//! Linux note: the `keyring` crate uses the Secret Service DBus API there.
//! Headless systems without a running secret-service daemon have no OS-backed
//! store; the handler reports `KeychainUnavailable` and consumers fail closed.

use std::sync::Arc;

use modus_reverse_rpc::{ReverseRpcError, ReverseRpcHandler, ReverseRpcServer};
use serde_json::Value;

const SERVICE: &str = "modus";
const ACCOUNT: &str = "storage-key";

/// Keychain seam so unit tests never touch a real OS store.
pub trait KeychainStore: Send + Sync {
  /// Ok(None) means no entry exists yet; Err means the backend is unavailable.
  fn get(&self) -> Result<Option<String>, String>;
  fn set(&self, value: &str) -> Result<(), String>;
}

pub struct NativeKeychainStore;

impl KeychainStore for NativeKeychainStore {
  fn get(&self) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(SERVICE, ACCOUNT).map_err(|e| e.to_string())?;
    match entry.get_password() {
      Ok(value) => Ok(Some(value)),
      Err(keyring::Error::NoEntry) => Ok(None),
      Err(error) => Err(error.to_string()),
    }
  }

  fn set(&self, value: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(SERVICE, ACCOUNT).map_err(|e| e.to_string())?;
    entry.set_password(value).map_err(|e| e.to_string())
  }
}

fn invalid_params(error: serde_json::Error) -> ReverseRpcError {
  ReverseRpcError::named("InvalidParams", format!("invalid keychain params: {error}"))
}

/// Pure SEC-06 keychain operation decision. This is production-consumed by
/// `keychain_reverse_rpc_handler`; only OS-store access remains behind the
/// `KeychainStore` I/O seam.
#[derive(Debug, Eq, PartialEq)]
pub enum KeychainOperation {
  Get,
  Set(String),
}

pub fn decide_keychain_operation(
  operation: &str,
  params: Value,
) -> Result<KeychainOperation, ReverseRpcError> {
  match operation {
    "keychain.get" => Ok(KeychainOperation::Get),
    "keychain.set" => {
      #[derive(serde::Deserialize)]
      struct SetParams {
        value: String,
      }
      let input: SetParams = serde_json::from_value(params).map_err(invalid_params)?;
      if input.value.is_empty() {
        return Err(ReverseRpcError::named(
          "InvalidParams",
          "keychain value must not be empty",
        ));
      }
      Ok(KeychainOperation::Set(input.value))
    }
    other => Err(ReverseRpcError::named(
      "UnknownOperation",
      format!("unknown keychain operation: {other}"),
    )),
  }
}

pub fn keychain_reverse_rpc_handler(store: Arc<dyn KeychainStore>) -> ReverseRpcHandler {
  Arc::new(move |operation, params, _cancellation| {
    let no_entry = || ReverseRpcError::named("NoEntry", "no keychain entry exists");
    let unavailable = |error: String| ReverseRpcError::named("KeychainUnavailable", error);
    match decide_keychain_operation(operation, params)? {
      KeychainOperation::Get => match store.get() {
        Ok(Some(value)) => Ok(Value::String(value)),
        Ok(None) => Err(no_entry()),
        Err(error) => Err(unavailable(error)),
      },
      KeychainOperation::Set(value) => {
        store.set(&value).map_err(unavailable)?;
        Ok(Value::Null)
      }
    }
  })
}

pub fn start_keychain_reverse_rpc(
  token: impl Into<String>,
) -> std::io::Result<ReverseRpcServer> {
  start_keychain_reverse_rpc_with_store(Arc::new(NativeKeychainStore), token)
}

pub fn start_keychain_reverse_rpc_with_store(
  store: Arc<dyn KeychainStore>,
  token: impl Into<String>,
) -> std::io::Result<ReverseRpcServer> {
  ReverseRpcServer::start(
    std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, 0)),
    token,
    keychain_reverse_rpc_handler(store),
  )
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::Mutex;

  struct MemoryStore {
    value: Mutex<Option<String>>,
    fail: Mutex<bool>,
  }

  impl KeychainStore for MemoryStore {
    fn get(&self) -> Result<Option<String>, String> {
      if *self.fail.lock().unwrap() {
        return Err("backend down".into());
      }
      Ok(self.value.lock().unwrap().clone())
    }

    fn set(&self, value: &str) -> Result<(), String> {
      if *self.fail.lock().unwrap() {
        return Err("backend down".into());
      }
      *self.value.lock().unwrap() = Some(value.to_string());
      Ok(())
    }
  }

  fn memory_store() -> Arc<MemoryStore> {
    Arc::new(MemoryStore {
      value: Mutex::new(None),
      fail: Mutex::new(false),
    })
  }

  #[test]
  fn get_reports_no_entry_until_set() {
    let store = memory_store();
    let handler = keychain_reverse_rpc_handler(store.clone());
    let cancellation = modus_reverse_rpc::CancellationToken::default();

    let missing = handler("keychain.get", Value::Null, cancellation.clone()).unwrap_err();
    assert_eq!(missing.name.as_deref(), Some("NoEntry"));

    handler(
      "keychain.set",
      serde_json::json!({ "value": "abc123" }),
      cancellation.clone(),
    )
    .unwrap();
    let value = handler("keychain.get", Value::Null, cancellation).unwrap();
    assert_eq!(value, Value::String("abc123".into()));
  }

  #[test]
  fn backend_failure_is_reported_as_unavailable() {
    let store = memory_store();
    let handler = keychain_reverse_rpc_handler(store.clone());
    let cancellation = modus_reverse_rpc::CancellationToken::default();
    *store.fail.lock().unwrap() = true;

    let error = handler("keychain.get", Value::Null, cancellation).unwrap_err();
    assert_eq!(error.name.as_deref(), Some("KeychainUnavailable"));
  }

  #[test]
  fn keychain_operation_decision_vectors() {
    assert_eq!(
      decide_keychain_operation("keychain.get", Value::Null).unwrap(),
      KeychainOperation::Get
    );
    assert_eq!(
      decide_keychain_operation("keychain.set", serde_json::json!({ "value": "secret" })).unwrap(),
      KeychainOperation::Set("secret".into())
    );
    assert!(
      decide_keychain_operation("keychain.set", serde_json::json!({ "value": "" })).is_err(),
      "empty keychain value must fail closed"
    );
    assert!(
      decide_keychain_operation("keychain.delete", Value::Null).is_err(),
      "unknown keychain operation must fail closed"
    );
  }

  #[test]
  fn rejects_empty_values_and_unknown_operations() {
    let store = memory_store();
    let handler = keychain_reverse_rpc_handler(store);
    let cancellation = modus_reverse_rpc::CancellationToken::default();

    let empty = handler("keychain.set", serde_json::json!({ "value": "" }), cancellation.clone())
      .unwrap_err();
    assert_eq!(empty.name.as_deref(), Some("InvalidParams"));

    let unknown = handler("keychain.delete", Value::Null, cancellation).unwrap_err();
    assert_eq!(unknown.name.as_deref(), Some("UnknownOperation"));
  }
}
