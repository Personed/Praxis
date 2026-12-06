use super::window_controls::WindowControlsRuntime;
use modus_reverse_rpc::{ReverseRpcError, ReverseRpcHandler, ReverseRpcServer};
use serde_json::Value;
use std::sync::Arc;

fn plugin_error(error: modus_plugin_core::PluginError) -> ReverseRpcError {
    ReverseRpcError::named("WindowControlsUnavailable", error.to_string())
}

pub fn window_controls_reverse_rpc_handler(runtime: WindowControlsRuntime) -> ReverseRpcHandler {
    Arc::new(move |operation, _params, _cancellation| match operation {
        "get_state" => runtime.state_value().map_err(plugin_error),
        "minimize" => runtime.minimize().map_err(plugin_error),
        "restore" => runtime.restore().map_err(plugin_error),
        "hide" => runtime.hide().map_err(plugin_error),
        "show" => runtime.show().map_err(plugin_error),
        other => Err(ReverseRpcError::named(
            "UnsupportedOperation",
            format!("unsupported window controls operation: {other}"),
        )),
    })
}

pub fn start_window_controls_reverse_rpc(
    runtime: WindowControlsRuntime,
    token: impl Into<String>,
) -> std::io::Result<ReverseRpcServer> {
    ReverseRpcServer::start(
        "127.0.0.1:0".parse().expect("loopback reverse RPC address"),
        token,
        window_controls_reverse_rpc_handler(runtime),
    )
}
