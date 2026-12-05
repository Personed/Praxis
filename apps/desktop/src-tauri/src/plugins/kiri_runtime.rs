//! REV-004 Kiri RuntimeManager reverse-RPC boundary.
//!
//! The durable state machine lives in `modus-kiri-runtime`; this module exposes
//! the Praxis-internal preparation contract to the sidecar over authenticated
//! loopback reverse-RPC. It deliberately does not expose raw mutation replay.

use modus_kiri_runtime::{EnsureReadyRequest, KiriRuntimeStore};
use modus_reverse_rpc::{ReverseRpcError, ReverseRpcHandler, ReverseRpcServer};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Arc;

fn invalid_params(error: serde_json::Error) -> ReverseRpcError {
    ReverseRpcError::named(
        "InvalidParams",
        format!("invalid Kiri runtime params: {error}"),
    )
}

fn store_error(error: modus_kiri_runtime::RuntimeManagerError) -> ReverseRpcError {
    ReverseRpcError::named(error.code, error.message)
}

fn required_string<'a>(params: &'a Value, key: &str) -> Result<&'a str, ReverseRpcError> {
    params
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| ReverseRpcError::named("InvalidParams", format!("missing non-empty {key}")))
}

fn operation_payload(
    operation: Option<modus_kiri_runtime::RuntimeOperation>,
) -> Result<Value, ReverseRpcError> {
    serde_json::to_value(operation)
        .map_err(|error| ReverseRpcError::named("Serialization", error.to_string()))
}

pub fn handle_kiri_runtime_operation(
    store: &KiriRuntimeStore,
    operation: &str,
    params: Value,
) -> Result<Value, ReverseRpcError> {
    match operation {
        "ensureReady" => {
            let request: EnsureReadyRequest =
                serde_json::from_value(params).map_err(invalid_params)?;
            serde_json::to_value(store.ensure_ready(&request).map_err(store_error)?)
                .map_err(|error| ReverseRpcError::named("Serialization", error.to_string()))
        }
        "getOperation" => operation_payload(
            store
                .get_operation(required_string(&params, "operationId")?)
                .map_err(store_error)?,
        ),
        "readEvents" => {
            let operation_id = required_string(&params, "operationId")?;
            let after_sequence = params
                .get("afterSequence")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            serde_json::to_value(
                store
                    .read_events(operation_id, after_sequence)
                    .map_err(store_error)?,
            )
            .map_err(|error| ReverseRpcError::named("Serialization", error.to_string()))
        }
        "cancelConsumer" => store
            .cancel_consumer(required_string(&params, "consumerId")?)
            .map_err(store_error),
        "retry" => serde_json::to_value(
            store
                .retry(required_string(&params, "operationId")?)
                .map_err(store_error)?,
        )
        .map_err(|error| ReverseRpcError::named("Serialization", error.to_string())),
        "exportDiagnostics" => {
            let operation_id = required_string(&params, "operationId")?;
            let directory = required_string(&params, "directory")?;
            let path = store
                .export_diagnostics(operation_id, PathBuf::from(directory))
                .map_err(store_error)?;
            Ok(json!({ "path": path, "externalSharing": false }))
        }
        other => Err(ReverseRpcError::named(
            "UnknownOperation",
            format!("unknown Kiri runtime operation: {other}"),
        )),
    }
}

fn database_path() -> PathBuf {
    crate::plugins::ui_language::user_data_dir().join("kiri-runtime.sqlite")
}

pub fn kiri_runtime_reverse_rpc_handler() -> std::io::Result<ReverseRpcHandler> {
    let store = Arc::new(
        KiriRuntimeStore::open(database_path())
            .map_err(|error| std::io::Error::other(error.to_string()))?,
    );
    Ok(Arc::new(move |operation, params, _cancellation| {
        handle_kiri_runtime_operation(&store, operation, params)
    }))
}

pub fn start_kiri_runtime_reverse_rpc(
    token: impl Into<String>,
) -> std::io::Result<ReverseRpcServer> {
    ReverseRpcServer::start(
        std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, 0)),
        token,
        kiri_runtime_reverse_rpc_handler()?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(request_id: &str, consumer_id: &str) -> Value {
        json!({
          "requestId": request_id,
          "consumerId": consumer_id,
          "installationId": "installation-test",
          "compatibleProfileKey": "linux-x64/reviewer-profile-v1",
          "platform": "linux-x64",
          "artifactVersion": "0.3.0",
          "artifactDigest": "digest",
          "manifestSelected": "matrix#linux-x64",
          "ownership": "managed"
        })
    }

    #[test]
    fn reverse_boundary_preserves_idempotency_and_events() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let first =
            handle_kiri_runtime_operation(&store, "ensureReady", params("request-1", "consumer-a"))
                .unwrap();
        let replay =
            handle_kiri_runtime_operation(&store, "ensureReady", params("request-1", "consumer-a"))
                .unwrap();
        assert_eq!(first["operationId"], replay["operationId"]);
        let events = handle_kiri_runtime_operation(
            &store,
            "readEvents",
            json!({"operationId": first["operationId"].as_str().unwrap(), "afterSequence": 0}),
        )
        .unwrap();
        assert_eq!(events.as_array().unwrap().len(), 1);
    }

    #[test]
    fn reverse_boundary_rejects_unknown_operation() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let error = handle_kiri_runtime_operation(&store, "replayMutation", json!({})).unwrap_err();
        assert_eq!(error.name.as_deref(), Some("UnknownOperation"));
    }
}
