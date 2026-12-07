//! SEC-03 CDP admission decision bridge for the Node sidecar.
//!
//! The pure decision lives in `modus-browser-core`; this module only exposes it
//! through the host's authenticated loopback reverse-RPC transport. The sidecar
//! remains responsible for transport-resolved session scoping and must fail
//! closed if this bridge is unavailable.

use modus_browser_core::cdp_policy::{
    CdpCallerContext, CdpCallerSurface, CdpCommandInput, CdpProtocolContext, CdpTargetContext,
    decide_cdp_input,
};
use modus_reverse_rpc::{ReverseRpcError, ReverseRpcHandler, ReverseRpcServer};
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RpcTargetContext {
    #[serde(default)]
    tab_id: Option<String>,
    #[serde(default)]
    target_id: Option<String>,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    root_session_id: Option<String>,
    #[serde(default)]
    frame_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum RpcCallerSurface {
    Agent,
    InternalPrivileged,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RpcCallerContext {
    surface: RpcCallerSurface,
    #[serde(default)]
    tool_name: Option<String>,
    #[serde(default)]
    agent_session_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RpcProtocolContext {
    chromium_version: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RpcCdpCommandInput {
    method: String,
    #[serde(default)]
    params: Option<Value>,
    target: RpcTargetContext,
    caller: RpcCallerContext,
    protocol: RpcProtocolContext,
}

fn invalid_params(error: serde_json::Error) -> ReverseRpcError {
    ReverseRpcError::named(
        "InvalidParams",
        format!("invalid CDP decision params: {error}"),
    )
}

/// Evaluate one complete CDP admission input through the stable Rust contract.
pub fn decide_cdp_policy_operation(
    operation: &str,
    params: Value,
) -> Result<Value, ReverseRpcError> {
    if operation != "cdp_policy.decide" {
        return Err(ReverseRpcError::named(
            "UnknownOperation",
            format!("unknown CDP policy operation: {operation}"),
        ));
    }
    let input: RpcCdpCommandInput = serde_json::from_value(params).map_err(invalid_params)?;
    let surface = match input.caller.surface {
        RpcCallerSurface::Agent => CdpCallerSurface::Agent,
        RpcCallerSurface::InternalPrivileged => CdpCallerSurface::InternalPrivileged,
    };
    let decision = decide_cdp_input(CdpCommandInput {
        method: &input.method,
        params: input.params.as_ref(),
        target: CdpTargetContext {
            tab_id: input.target.tab_id.as_deref(),
            target_id: input.target.target_id.as_deref(),
            session_id: input.target.session_id.as_deref(),
            root_session_id: input.target.root_session_id.as_deref(),
            frame_id: input.target.frame_id.as_deref(),
        },
        caller: CdpCallerContext {
            surface,
            tool_name: input.caller.tool_name.as_deref(),
            agent_session_id: input.caller.agent_session_id.as_deref(),
        },
        protocol: CdpProtocolContext {
            chromium_version: &input.protocol.chromium_version,
        },
    });
    serde_json::to_value(decision)
        .map_err(|error| ReverseRpcError::named("DecisionSerialization", error.to_string()))
}

pub fn cdp_policy_reverse_rpc_handler() -> ReverseRpcHandler {
    std::sync::Arc::new(|operation, params, _cancellation| {
        decide_cdp_policy_operation(operation, params)
    })
}

pub fn start_cdp_policy_reverse_rpc(token: impl Into<String>) -> std::io::Result<ReverseRpcServer> {
    ReverseRpcServer::start(
        std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, 0)),
        token,
        cdp_policy_reverse_rpc_handler(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn complete_input(method: &str, params: Value) -> Value {
        serde_json::json!({
          "method": method,
          "params": params,
          "target": {
            "tabId": "tab-1",
            "targetId": "target-1",
            "sessionId": "root-session",
            "rootSessionId": "root-session"
          },
          "caller": {
            "surface": "agent",
            "toolName": "browser_cdp",
            "agentSessionId": "agent-1"
          },
          "protocol": {
            "chromiumVersion": modus_browser_core::cdp_policy::cdp_catalog_audited_chromium().unwrap()
          }
        })
    }

    #[test]
    fn decision_round_trips_through_rpc_contract() {
        let allowed = decide_cdp_policy_operation(
            "cdp_policy.decide",
            complete_input("DOM.getDocument", serde_json::json!({})),
        )
        .unwrap();
        assert_eq!(allowed["allowed"], true);
        assert_eq!(allowed["readOnly"], true);

        let denied = decide_cdp_policy_operation(
            "cdp_policy.decide",
            complete_input("Network.getAllCookies", serde_json::json!({})),
        )
        .unwrap();
        assert_eq!(denied["allowed"], false);
        assert_eq!(denied["reason"], "method-outside-exact-catalog");
    }

    #[test]
    fn navigation_params_reach_the_rust_decision() {
        let denied = decide_cdp_policy_operation(
            "cdp_policy.decide",
            complete_input(
                "Page.navigate",
                serde_json::json!({ "url": "file:///etc/passwd" }),
            ),
        )
        .unwrap();
        assert_eq!(denied["allowed"], false);
        assert_eq!(denied["reason"], "navigation-url-outside-browser-policy");
    }

    #[test]
    fn decision_round_trips_over_authenticated_loopback_wire() {
        use std::io::{BufRead, BufReader, Write};

        let server = start_cdp_policy_reverse_rpc("wire-token").unwrap();
        let mut stream = std::net::TcpStream::connect(server.addr()).unwrap();
        let invoke = serde_json::json!({
          "type": "invoke",
          "id": "1",
          "token": "wire-token",
          "operation": "cdp_policy.decide",
          "params": complete_input("Network.getAllCookies", serde_json::json!({}))
        });
        writeln!(stream, "{}", invoke).unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let frame: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(frame["type"], "result");
        assert_eq!(frame["value"]["allowed"], false);
        assert_eq!(frame["value"]["reason"], "method-outside-exact-catalog");
        server.shutdown();
    }

    #[test]
    fn camel_case_internal_surface_reaches_the_rust_decision() {
        let mut input = complete_input("Runtime.evaluate", serde_json::json!({}));
        input["caller"]["surface"] = serde_json::json!("internalPrivileged");
        let denied = decide_cdp_policy_operation("cdp_policy.decide", input).unwrap();
        assert_eq!(denied["allowed"], false);
        assert_eq!(denied["reason"], "internal-caller-channel-unimplemented");
    }

    #[test]
    fn malformed_or_unknown_operations_fail_before_decision() {
        assert!(
            decide_cdp_policy_operation("cdp_policy.decide", serde_json::json!({}))
                .unwrap_err()
                .name
                .as_deref()
                == Some("InvalidParams")
        );
        assert!(
            decide_cdp_policy_operation("cdp_policy.other", Value::Null)
                .unwrap_err()
                .name
                .as_deref()
                == Some("UnknownOperation")
        );
    }
}
