//! Pure MCP config snapshot reducer/composition.
//!
//! This mirrors the state transition hidden behind `latestConfigFiles` in the
//! TypeScript runtime, but models that state explicitly. It performs no IPC,
//! file I/O, trust-store access, process spawning, or live connection work.

use serde_json::{Map, Value};

use crate::config::{NodePathPlatform, load_mcp_config_files, mcp_config_paths_for};

fn empty_file(path: &str) -> Value {
    let mut output = Map::new();
    output.insert("path".to_string(), Value::String(path.to_string()));
    output.insert("seq".to_string(), Value::Number(0.into()));
    output.insert("exists".to_string(), Value::Bool(false));
    Value::Object(output)
}

fn seq(value: &Value) -> f64 {
    value.get("seq").and_then(Value::as_f64).unwrap_or(0.0)
}

/// Accept the newest raw state per candidate `mcp.json` path.
///
/// Returns the accepted files in `mcpConfigPaths(cwd)` order plus the complete
/// updated explicit state. Unrelated state entries are preserved. A missing or
/// stale incoming snapshot never replaces a newer accepted one.
pub fn accept_mcp_config_files(
    platform: NodePathPlatform,
    cwd: &str,
    home: &str,
    latest: &Map<String, Value>,
    config_files: &[Value],
) -> (Vec<Value>, Map<String, Value>) {
    let mut next_state = latest.clone();
    let accepted = mcp_config_paths_for(platform, cwd, home)
        .into_iter()
        .enumerate()
        .map(|(index, path)| {
            let incoming = config_files.get(index).filter(|value| value.is_object());
            let current = next_state.get(&path);
            let stale = match (current, incoming) {
                (Some(current), Some(incoming)) => seq(current) >= seq(incoming),
                _ => false,
            };
            if incoming.is_none() || stale {
                return current.cloned().unwrap_or_else(|| empty_file(&path));
            }
            let mut accepted = incoming.unwrap().as_object().unwrap().clone();
            accepted.insert("path".to_string(), Value::String(path.clone()));
            let accepted = Value::Object(accepted);
            next_state.insert(path, accepted.clone());
            accepted
        })
        .collect();
    (accepted, next_state)
}

/// Compose the explicit snapshot reducer with config loading and the stdio
/// workspace-`cwd` default from `resolvedWorkspaceMcpConfigs`.
pub fn resolve_workspace_mcp_configs(
    platform: NodePathPlatform,
    cwd: &str,
    home: &str,
    latest: &Map<String, Value>,
    config_files: &[Value],
    env: &Map<String, Value>,
) -> (Vec<Value>, Map<String, Value>) {
    let (accepted, next_state) = accept_mcp_config_files(platform, cwd, home, latest, config_files);
    let loaded = load_mcp_config_files(&accepted, env);
    let servers = loaded["servers"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|server| {
            let Value::Object(mut object) = server else {
                return server;
            };
            if object.get("transport").and_then(Value::as_str) == Some("stdio")
                && !object.contains_key("cwd")
            {
                object.insert("cwd".to_string(), Value::String(cwd.to_string()));
            }
            Value::Object(object)
        })
        .collect();
    (servers, next_state)
}
