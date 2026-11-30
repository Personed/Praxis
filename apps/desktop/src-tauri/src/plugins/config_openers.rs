use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const CONFIG_OPENERS_PLUGIN_ID: &str = "@modus/config-openers";
pub const CAPABILITY_MCP_OPEN_CONFIG: &str = "mcp.open-config";
pub const CAPABILITY_SKILLS_OPEN_DIR: &str = "skills.open-dir";
pub const CAPABILITY_SUBAGENTS_OPEN_DIR: &str = "subagents.open-dir";

const CAPABILITIES: [&str; 3] = [
  CAPABILITY_MCP_OPEN_CONFIG,
  CAPABILITY_SKILLS_OPEN_DIR,
  CAPABILITY_SUBAGENTS_OPEN_DIR,
];

const MCP_CONFIG_TEMPLATE: &str = r#"{
  "mcpServers": {
    "example-stdio": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
      "disabled": true
    },
    "example-http": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${env:EXAMPLE_TOKEN}" },
      "disabled": true
    }
  }
}
"#;

fn invalid_input(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn cwd_input(input: &Value, channel: &str) -> PluginResult<PathBuf> {
  let Some(cwd) = input.as_str().map(str::trim).filter(|cwd| !cwd.is_empty()) else {
    return Err(invalid_input(channel));
  };
  Ok(PathBuf::from(cwd))
}

fn io_error(action: &str, error: std::io::Error) -> PluginError {
  PluginError::execution(format!("could not {action}: {error}"))
}

fn ensure_mcp_config(cwd: &Path) -> PluginResult<PathBuf> {
  let path = cwd.join(".modus").join("mcp.json");
  // Same lock as the mcp.json writers: the exists check and template write must not
  // interleave with an upsert creating the file.
  let _guard = super::mcp_config::lock_mcp_config();
  if !path.exists() {
    if let Some(parent) = path.parent() {
      fs::create_dir_all(parent).map_err(|error| io_error("create MCP config directory", error))?;
    }
    fs::write(&path, MCP_CONFIG_TEMPLATE).map_err(|error| io_error("create MCP config", error))?;
  }
  Ok(path)
}

fn ensure_dir(path: &Path, action: &str) -> PluginResult<PathBuf> {
  fs::create_dir_all(path).map_err(|error| io_error(action, error))?;
  Ok(path.to_path_buf())
}

fn skills_dir(cwd: &Path) -> PathBuf {
  cwd.join(".modus").join("skills")
}

fn subagents_dir(cwd: &Path, scope: &str) -> PathBuf {
  if scope == "user" {
    dirs::home_dir()
      .unwrap_or_else(|| PathBuf::from("."))
      .join(".modus")
      .join("agents")
  } else {
    cwd.join(".modus").join("agents")
  }
}

fn open(path: &Path) -> PluginResult<Value> {
  crate::plugins::file_open::open_path(path)?;
  Ok(Value::String(path.to_string_lossy().to_string()))
}

fn open_mcp_config(input: &Value) -> PluginResult<Value> {
  let cwd = cwd_input(input, "mcp:open-config")?;
  open(&ensure_mcp_config(&cwd)?)
}

fn open_skills_dir(input: &Value) -> PluginResult<Value> {
  let cwd = cwd_input(input, "skills:open-dir")?;
  open(&ensure_dir(&skills_dir(&cwd), "create skills directory")?)
}

fn open_subagents_dir(input: &Value) -> PluginResult<Value> {
  let Some(object) = input.as_object() else {
    return Err(invalid_input("subagents:open-dir"));
  };
  let Some(cwd) = object
    .get("cwd")
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|cwd| !cwd.is_empty())
  else {
    return Err(invalid_input("subagents:open-dir"));
  };
  let scope = match object.get("scope") {
    None | Some(Value::Null) => "workspace",
    Some(value) => {
      let Some(scope) = value.as_str() else {
        return Err(invalid_input("subagents:open-dir"));
      };
      if scope != "user" && scope != "workspace" {
        return Err(invalid_input("subagents:open-dir"));
      }
      scope
    }
  };
  open(&ensure_dir(
    &subagents_dir(Path::new(cwd), scope),
    "create subagents directory",
  )?)
}

#[derive(Clone, Copy)]
enum ConfigOpenersCapabilityKind {
  McpOpenConfig,
  SkillsOpenDir,
  SubagentsOpenDir,
}

struct ConfigOpenersCapability {
  kind: ConfigOpenersCapabilityKind,
}

impl CapabilityImplementation for ConfigOpenersCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        ConfigOpenersCapabilityKind::McpOpenConfig => open_mcp_config(&context),
        ConfigOpenersCapabilityKind::SkillsOpenDir => open_skills_dir(&context),
        ConfigOpenersCapabilityKind::SubagentsOpenDir => open_subagents_dir(&context),
      }
    })
  }
}

pub struct ConfigOpenersPlugin;

impl ConfigOpenersPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: CONFIG_OPENERS_PLUGIN_ID.to_string(),
      name: "Modus Config Openers".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Workspace MCP, skills, and subagents configuration open actions".to_string(),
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

impl ModusPlugin for ConfigOpenersPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| {
        let kind = match *capability {
          CAPABILITY_MCP_OPEN_CONFIG => ConfigOpenersCapabilityKind::McpOpenConfig,
          CAPABILITY_SKILLS_OPEN_DIR => ConfigOpenersCapabilityKind::SkillsOpenDir,
          CAPABILITY_SUBAGENTS_OPEN_DIR => ConfigOpenersCapabilityKind::SubagentsOpenDir,
          _ => unreachable!("unmapped config opener capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(ConfigOpenersCapability { kind }),
        }
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn temp_root(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
      "modus-config-openers-test-{name}-{}",
      std::process::id()
    ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root
  }

  #[test]
  fn creates_mcp_config_once_with_template() {
    let root = temp_root("mcp");
    let path = ensure_mcp_config(&root).unwrap();
    assert_eq!(path, root.join(".modus").join("mcp.json"));
    assert_eq!(fs::read_to_string(&path).unwrap(), MCP_CONFIG_TEMPLATE);
    fs::write(&path, "custom").unwrap();
    ensure_mcp_config(&root).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "custom");
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn template_creation_waits_for_the_mcp_config_lock() {
    let root = temp_root("mcp-lock");
    let guard = super::super::mcp_config::lock_mcp_config();
    let worker_root = root.clone();
    let worker = std::thread::spawn(move || ensure_mcp_config(&worker_root).unwrap());
    std::thread::sleep(std::time::Duration::from_millis(100));
    assert!(!root.join(".modus").join("mcp.json").exists());
    drop(guard);
    assert_eq!(worker.join().unwrap(), root.join(".modus").join("mcp.json"));
    assert!(root.join(".modus").join("mcp.json").exists());
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn resolves_workspace_and_user_config_directories() {
    let root = temp_root("dirs");
    assert_eq!(skills_dir(&root), root.join(".modus").join("skills"));
    assert_eq!(subagents_dir(&root, "workspace"), root.join(".modus").join("agents"));
    assert!(subagents_dir(&root, "user").ends_with(".modus/agents") || subagents_dir(&root, "user").ends_with(".modus\\agents"));
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn validates_subagents_open_input() {
    assert!(open_subagents_dir(&serde_json::json!({"cwd":""})).is_err());
    assert!(open_subagents_dir(&serde_json::json!({"cwd":"/tmp","scope":"bad"})).is_err());
  }

  #[test]
  fn manifest_exposes_config_opener_capabilities() {
    let manifest = ConfigOpenersPlugin::manifest_definition();
    let provided = manifest
      .provides
      .iter()
      .map(|item| item.capability.as_str())
      .collect::<Vec<_>>();
    assert_eq!(provided, CAPABILITIES);
  }
}
