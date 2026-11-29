use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

pub const FILE_OPEN_PLUGIN_ID: &str = "@modus/file-open";
pub const CAPABILITY_OPEN: &str = "file.open";

const CAPABILITIES: [&str; 1] = [CAPABILITY_OPEN];

fn invalid_input(message: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for file:open: {message}"))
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

fn absolutize(path: &Path) -> PluginResult<PathBuf> {
  if path.is_absolute() {
    return Ok(normalize_path(path));
  }
  let current_dir = std::env::current_dir()
    .map_err(|error| PluginError::execution(format!("could not resolve process cwd: {error}")))?;
  Ok(normalize_path(&current_dir.join(path)))
}

fn required_string<'a>(input: &'a Value, key: &str) -> PluginResult<&'a str> {
  let Some(raw) = input.get(key).and_then(Value::as_str) else {
    return Err(invalid_input("expected object"));
  };
  let trimmed = raw.trim();
  if trimmed.is_empty() {
    return Err(invalid_input("expected object"));
  }
  Ok(trimmed)
}

pub fn resolve_workspace_path(cwd: &str, path: &str) -> PluginResult<PathBuf> {
  let root = absolutize(Path::new(cwd))?;
  let target_input = Path::new(path);
  let target = if target_input.is_absolute() {
    normalize_path(target_input)
  } else {
    normalize_path(&root.join(target_input))
  };
  if target != root && !target.starts_with(&root) {
    return Err(PluginError::execution(
      "Refusing to open a path outside the workspace.",
    ));
  }
  Ok(target)
}

fn opener() -> &'static str {
  if cfg!(target_os = "macos") {
    "open"
  } else if cfg!(target_os = "windows") {
    "explorer"
  } else {
    "xdg-open"
  }
}

pub(crate) fn open_path(path: &Path) -> PluginResult<()> {
  let mut child = Command::new(opener())
    .arg(path)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .spawn()
    .map_err(|error| PluginError::execution(format!("could not open path: {error}")))?;
  std::thread::spawn(move || {
    let _ = child.wait();
  });
  Ok(())
}

fn open_workspace_file(input: &Value) -> PluginResult<Value> {
  if !input.is_object() {
    return Err(invalid_input("expected object"));
  }
  let cwd = required_string(input, "cwd")?;
  let path = required_string(input, "path")?;
  let target = resolve_workspace_path(cwd, path)?;
  open_path(&target)?;
  Ok(Value::Null)
}

struct FileOpenCapability;

impl CapabilityImplementation for FileOpenCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { open_workspace_file(&context) })
  }
}

pub struct FileOpenPlugin;

impl FileOpenPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: FILE_OPEN_PLUGIN_ID.to_string(),
      name: "Modus File Open".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Sandboxed workspace file opening in the OS default application".to_string(),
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

impl ModusPlugin for FileOpenPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    vec![PluginCapabilityProvider {
      capability_id: CAPABILITY_OPEN.to_string(),
      capability_api_version: "1.0.0".to_string(),
      implementation: Arc::new(FileOpenCapability),
    }]
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn resolves_relative_paths_inside_workspace() {
    assert_eq!(
      resolve_workspace_path("/repo/project", "src/main.rs").unwrap(),
      PathBuf::from("/repo/project/src/main.rs")
    );
    assert_eq!(
      resolve_workspace_path("/repo/project", "./src/../Cargo.toml").unwrap(),
      PathBuf::from("/repo/project/Cargo.toml")
    );
  }

  #[test]
  fn accepts_workspace_root_and_descendant_absolute_paths() {
    assert_eq!(
      resolve_workspace_path("/repo/project", ".").unwrap(),
      PathBuf::from("/repo/project")
    );
    assert_eq!(
      resolve_workspace_path("/repo/project", "/repo/project/file.txt").unwrap(),
      PathBuf::from("/repo/project/file.txt")
    );
  }

  #[test]
  fn rejects_parent_and_absolute_paths_outside_workspace() {
    assert!(resolve_workspace_path("/repo/project", "../outside.txt").is_err());
    assert!(resolve_workspace_path("/repo/project", "/repo/other/file.txt").is_err());
    assert!(resolve_workspace_path("/repo/project", "/repo/project-other/file.txt").is_err());
  }

  #[test]
  fn validates_required_strings() {
    assert!(open_workspace_file(&serde_json::json!({ "cwd": "/repo", "path": "" })).is_err());
    assert!(open_workspace_file(&serde_json::json!({ "cwd": " ", "path": "a" })).is_err());
    assert!(open_workspace_file(&serde_json::json!([])).is_err());
  }

  #[test]
  fn manifest_exposes_file_open_capability() {
    let manifest = FileOpenPlugin::manifest_definition();
    assert_eq!(manifest.provides.len(), 1);
    assert_eq!(manifest.provides[0].capability, CAPABILITY_OPEN);
  }
}
