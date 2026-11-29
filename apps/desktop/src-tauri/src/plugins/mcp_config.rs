use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::{Map, Value};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

pub const MCP_CONFIG_PLUGIN_ID: &str = "@modus/mcp-config";
pub const CAPABILITY_ENTRY: &str = "mcp.entry";
const CAPABILITIES: [&str; 1] = [CAPABILITY_ENTRY];

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn home_dir() -> PathBuf {
  dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

fn normalize_path(path: &Path) -> PathBuf {
  let mut normalized = PathBuf::new();
  for component in path.components() {
    match component {
      Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
      Component::RootDir => normalized.push(component.as_os_str()),
      Component::CurDir => {}
      Component::ParentDir => {
        if !normalized.pop() && !path.is_absolute() {
          normalized.push("..");
        }
      }
      Component::Normal(part) => normalized.push(part),
    }
  }
  normalized
}

fn user_mcp_config_path(home: &Path) -> PathBuf {
  home.join(".modus").join("mcp.json")
}

fn mcp_config_paths(cwd: &Path, home: &Path) -> [PathBuf; 2] {
  [normalize_path(&user_mcp_config_path(home)), normalize_path(&cwd.join(".modus").join("mcp.json"))]
}

fn as_object(value: &Value) -> Option<&Map<String, Value>> {
  value.as_object()
}

fn looks_like_server_map(record: &Map<String, Value>) -> bool {
  record.values().any(|value| {
    value
      .as_object()
      .is_some_and(|server| server.get("command").is_some_and(Value::is_string) || server.get("url").is_some_and(Value::is_string))
  })
}

fn find_server_map(root: &Value) -> Option<&Map<String, Value>> {
  let record = as_object(root)?;
  if let Some(map) = record
    .get("mcp")
    .and_then(as_object)
    .and_then(|mcp| mcp.get("servers"))
    .and_then(as_object)
  {
    return Some(map);
  }
  for key in ["servers", "mcpServers", "mcp_servers"] {
    if let Some(map) = record.get(key).and_then(as_object) {
      return Some(map);
    }
  }
  looks_like_server_map(record).then_some(record)
}

fn read_mcp_document(path: &Path) -> Result<Value, ()> {
  if !path.exists() {
    return Ok(serde_json::json!({ "mcpServers": {} }));
  }
  let bytes = fs::read(path).map_err(|_| ())?;
  let text = String::from_utf8_lossy(&bytes);
  let parsed = serde_json::from_str::<Value>(&text).map_err(|_| ())?;
  if parsed.is_object() {
    Ok(parsed)
  } else {
    Ok(serde_json::json!({}))
  }
}

fn raw_mcp_entry(cwd: &Path, name: &str, home: &Path) -> Value {
  let paths = mcp_config_paths(cwd, home);
  for path in paths.iter().rev() {
    if !path.exists() {
      continue;
    }
    let Ok(doc) = read_mcp_document(path) else {
      continue;
    };
    let Some(map) = find_server_map(&doc) else {
      continue;
    };
    let Some(entry) = map.get(name) else {
      continue;
    };
    if entry.is_object() || entry.is_array() {
      return serde_json::json!({
        "source": path.to_string_lossy(),
        "entry": entry,
      });
    }
  }
  Value::Null
}

fn read_entry(input: &Value) -> PluginResult<Value> {
  let Some(object) = input.as_object() else {
    return Err(invalid("mcp:entry"));
  };
  let Some(cwd) = object.get("cwd").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()) else {
    return Err(invalid("mcp:entry"));
  };
  let Some(name) = object.get("name").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()) else {
    return Err(invalid("mcp:entry"));
  };
  Ok(raw_mcp_entry(Path::new(cwd), name, &home_dir()))
}

struct McpEntryCapability;

impl CapabilityImplementation for McpEntryCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { read_entry(&context) })
  }
}

pub struct McpConfigPlugin;

impl McpConfigPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: MCP_CONFIG_PLUGIN_ID.to_string(),
      name: "Modus MCP configuration".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Read-only raw MCP configuration entry lookup".to_string(),
      trust_level: TrustLevel::Core,
      provides: CAPABILITIES
        .iter()
        .map(|capability| modus_plugin_core::CapabilityProvision {
          capability: (*capability).to_string(),
          api_version: "1.0.0".to_string(),
          config: None,
        })
        .collect(),
      requires: PluginRequirements {
        modus: ">=0.2.0".to_string(),
        capabilities: Vec::new(),
        plugins: Vec::new(),
      },
      permissions: PluginPermissions::default(),
    }
  }
}

impl ModusPlugin for McpConfigPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    vec![PluginCapabilityProvider {
      capability_id: CAPABILITY_ENTRY.to_string(),
      capability_api_version: "1.0.0".to_string(),
      implementation: Arc::new(McpEntryCapability),
    }]
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn temp_root(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("modus-mcp-test-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root
  }

  fn write_config(root: &Path, text: &str) -> PathBuf {
    let path = root.join(".modus").join("mcp.json");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, text).unwrap();
    path
  }

  #[test]
  fn workspace_entry_wins_and_stays_raw() {
    let cwd = temp_root("cwd");
    let home = temp_root("home");
    write_config(&home, r#"{"mcpServers":{"server":{"command":"user"}}}"#);
    let workspace_path = write_config(
      &cwd,
      r#"{"mcpServers":{"server":{"command":"npx","args":["${env:TOKEN}"],"env":{"TOKEN":"${env:TOKEN}"}}}}"#,
    );
    let result = raw_mcp_entry(&cwd, "server", &home);
    assert_eq!(result["source"], workspace_path.to_string_lossy().to_string());
    assert_eq!(result["entry"]["command"], "npx");
    assert_eq!(result["entry"]["args"][0], "${env:TOKEN}");
    let _ = fs::remove_dir_all(cwd);
    let _ = fs::remove_dir_all(home);
  }

  #[test]
  fn invalid_higher_precedence_file_falls_back_to_user() {
    let cwd = temp_root("invalid-cwd");
    let home = temp_root("invalid-home");
    write_config(&cwd, "not json");
    write_config(&home, r#"{"mcpServers":{"server":{"url":"https://example.test/mcp"}}}"#);
    let result = raw_mcp_entry(&cwd, "server", &home);
    assert_eq!(result["entry"]["url"], "https://example.test/mcp");
    let _ = fs::remove_dir_all(cwd);
    let _ = fs::remove_dir_all(home);
  }

  #[test]
  fn recognizes_nested_and_inferred_server_maps() {
    let cwd = temp_root("shapes-cwd");
    let home = temp_root("shapes-home");
    write_config(&cwd, r#"{"mcp":{"servers":{"nested":{"command":"nested"}}},"servers":{"wrong":{"command":"wrong"}}}"#);
    assert_eq!(raw_mcp_entry(&cwd, "nested", &home)["entry"]["command"], "nested");
    write_config(&cwd, r#"{"direct":{"url":"https://example.test/direct"}}"#);
    assert_eq!(raw_mcp_entry(&cwd, "direct", &home)["entry"]["url"], "https://example.test/direct");
    let _ = fs::remove_dir_all(cwd);
    let _ = fs::remove_dir_all(home);
  }

  #[test]
  fn arrays_count_as_raw_objects_but_missing_entries_are_null() {
    let cwd = temp_root("array-cwd");
    let home = temp_root("array-home");
    write_config(&cwd, r#"{"mcpServers":{"arrayish":[1,2],"missing":null}}"#);
    assert_eq!(raw_mcp_entry(&cwd, "arrayish", &home)["entry"][1], 2);
    assert_eq!(raw_mcp_entry(&cwd, "missing", &home), Value::Null);
    assert_eq!(raw_mcp_entry(&cwd, "other", &home), Value::Null);
    let _ = fs::remove_dir_all(cwd);
    let _ = fs::remove_dir_all(home);
  }

  #[test]
  fn manifest() {
    assert_eq!(McpConfigPlugin::manifest_definition().provides.len(), 1);
  }
}
