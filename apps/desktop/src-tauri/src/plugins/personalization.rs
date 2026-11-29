use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const PERSONALIZATION_PLUGIN_ID: &str = "@modus/personalization";
pub const CAPABILITY_GET: &str = "personalization.get";
pub const CAPABILITY_SAVE: &str = "personalization.save";
pub const CAPABILITY_OPEN: &str = "personalization.open";

const CAPABILITIES: [&str; 3] = [CAPABILITY_GET, CAPABILITY_SAVE, CAPABILITY_OPEN];
const BASE_FILE: &str = "AGENTS.md";
const OVERRIDE_FILE: &str = "AGENTS.override.md";
const MAX_CONTENT_UTF16: usize = 200_000;

fn personalization_dir() -> PathBuf {
  dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join(".modus")
}

fn read_file(path: &Path) -> Option<String> {
  fs::metadata(path).ok()?.is_file().then(|| fs::read_to_string(path).ok())?
}

fn paths(root: &Path) -> (PathBuf, PathBuf) {
  (root.join(BASE_FILE), root.join(OVERRIDE_FILE))
}

fn active_path(root: &Path) -> PathBuf {
  let (base, override_path) = paths(root);
  if read_file(&override_path).is_some_and(|content| !content.trim().is_empty()) {
    override_path
  } else {
    base
  }
}

fn state(root: &Path) -> Value {
  let (base, override_path) = paths(root);
  let active = active_path(root);
  serde_json::json!({
    "basePath": base.to_string_lossy(),
    "overridePath": override_path.to_string_lossy(),
    "activePath": active.to_string_lossy(),
    "overrideActive": active == override_path,
    "content": read_file(&active).unwrap_or_default(),
  })
}

fn io_error(action: &str, error: std::io::Error) -> PluginError {
  PluginError::execution(format!("could not {action}: {error}"))
}

fn save(root: &Path, input: &Value) -> PluginResult<Value> {
  let Some(content) = input.get("content").and_then(Value::as_str) else {
    return Err(PluginError::execution("Invalid IPC payload for personalization:save: expected object"));
  };
  if content.encode_utf16().count() > MAX_CONTENT_UTF16 {
    return Err(PluginError::execution("Invalid IPC payload for personalization:save: expected object"));
  }
  let path = active_path(root);
  if let Some(parent) = path.parent() {
    fs::create_dir_all(parent).map_err(|error| io_error("create personalization directory", error))?;
  }
  fs::write(&path, content).map_err(|error| io_error("save personalization", error))?;
  Ok(state(root))
}

fn ensure_file(root: &Path) -> PluginResult<PathBuf> {
  let current = state(root);
  let active = PathBuf::from(current["activePath"].as_str().unwrap_or_default());
  if let Some(parent) = active.parent() {
    fs::create_dir_all(parent).map_err(|error| io_error("create personalization directory", error))?;
  }
  if !active.exists() {
    let content = current["content"].as_str().unwrap_or_default();
    fs::write(&active, content).map_err(|error| io_error("create personalization file", error))?;
  }
  Ok(active)
}

fn open(root: &Path) -> PluginResult<Value> {
  let path = ensure_file(root)?;
  crate::plugins::file_open::open_path(&path)?;
  Ok(Value::String(path.to_string_lossy().to_string()))
}

#[derive(Clone, Copy)]
enum PersonalizationCapabilityKind { Get, Save, Open }

struct PersonalizationCapability { kind: PersonalizationCapabilityKind }

impl CapabilityImplementation for PersonalizationCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      let root = personalization_dir();
      match self.kind {
        PersonalizationCapabilityKind::Get => Ok(state(&root)),
        PersonalizationCapabilityKind::Save => save(&root, &context),
        PersonalizationCapabilityKind::Open => open(&root),
      }
    })
  }
}

pub struct PersonalizationPlugin;

impl PersonalizationPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: PERSONALIZATION_PLUGIN_ID.to_string(),
      name: "Modus Personalization".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Global AGENTS.md personalization state and editor integration".to_string(),
      trust_level: TrustLevel::Core,
      provides: CAPABILITIES.iter().map(|capability| modus_plugin_core::CapabilityProvision {
        capability: (*capability).to_string(), api_version: "1.0.0".to_string(), config: None,
      }).collect(),
      requires: PluginRequirements { modus: ">=0.2.0".to_string(), capabilities: Vec::new(), plugins: Vec::new() },
      permissions: PluginPermissions::default(),
    }
  }
}

impl ModusPlugin for PersonalizationPlugin {
  fn manifest(&self) -> PluginManifest { Self::manifest_definition() }
  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES.iter().map(|capability| {
      let kind = match *capability {
        CAPABILITY_GET => PersonalizationCapabilityKind::Get,
        CAPABILITY_SAVE => PersonalizationCapabilityKind::Save,
        CAPABILITY_OPEN => PersonalizationCapabilityKind::Open,
        _ => unreachable!(),
      };
      PluginCapabilityProvider {
        capability_id: (*capability).to_string(), capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(PersonalizationCapability { kind }),
      }
    }).collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn temp_root(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("modus-personalization-test-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root
  }

  #[test]
  fn override_is_active_only_when_non_whitespace() {
    let root = temp_root("override");
    fs::write(root.join(BASE_FILE), "base").unwrap();
    assert_eq!(state(&root)["content"], "base");
    fs::write(root.join(OVERRIDE_FILE), "  \n").unwrap();
    assert_eq!(state(&root)["activePath"], root.join(BASE_FILE).to_string_lossy().to_string());
    fs::write(root.join(OVERRIDE_FILE), "override").unwrap();
    let value = state(&root);
    assert_eq!(value["content"], "override");
    assert_eq!(value["overrideActive"], true);
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn save_writes_to_active_path_and_validates_size() {
    let root = temp_root("save");
    save(&root, &serde_json::json!({"content":"hello"})).unwrap();
    assert_eq!(fs::read_to_string(root.join(BASE_FILE)).unwrap(), "hello");
    assert!(save(&root, &serde_json::json!({"content":"x".repeat(200_001)})).is_err());
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn manifest_exposes_personalization_capabilities() {
    let manifest = PersonalizationPlugin::manifest_definition();
    let provided = manifest.provides.iter().map(|item| item.capability.as_str()).collect::<Vec<_>>();
    assert_eq!(provided, CAPABILITIES);
  }
}
