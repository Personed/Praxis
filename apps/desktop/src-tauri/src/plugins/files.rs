use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

pub const FILES_PLUGIN_ID: &str = "@modus/files";
pub const CAPABILITY_LIST: &str = "files.list";
pub const CAPABILITY_READ: &str = "files.read";
const CAPABILITIES: [&str; 2] = [CAPABILITY_LIST, CAPABILITY_READ];
const MAX_READ_BYTES: usize = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES: usize = 8000;

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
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

fn resolve_within(root: &Path, target: &str) -> PluginResult<PathBuf> {
  let root = normalize_path(&root.absolutize().unwrap_or_else(|_| root.to_path_buf()));
  let raw = Path::new(target);
  let absolute = if raw.is_absolute() { raw.to_path_buf() } else { root.join(raw) };
  let absolute = normalize_path(&absolute);
  if absolute != root && !absolute.starts_with(&root) {
    return Err(PluginError::execution("Refusing to access a path outside the workspace."));
  }
  Ok(absolute)
}

trait Absolutize {
  fn absolutize(&self) -> std::io::Result<PathBuf>;
}
impl Absolutize for Path {
  fn absolutize(&self) -> std::io::Result<PathBuf> {
    if self.is_absolute() { Ok(self.to_path_buf()) } else { Ok(std::env::current_dir()?.join(self)) }
  }
}

fn rel_path(root: &Path, path: &Path) -> String {
  path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

fn input_object<'a>(input: &'a Value, channel: &str) -> PluginResult<&'a serde_json::Map<String, Value>> {
  input.as_object().ok_or_else(|| invalid(channel))
}

fn required_str<'a>(object: &'a serde_json::Map<String, Value>, key: &str, channel: &str) -> PluginResult<&'a str> {
  object.get(key).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()).ok_or_else(|| invalid(channel))
}

fn list_files(input: &Value) -> PluginResult<Value> {
  let object = input_object(input, "files:list")?;
  let cwd = required_str(object, "cwd", "files:list")?;
  let root = normalize_path(&Path::new(cwd).absolutize().unwrap_or_else(|_| PathBuf::from(cwd)));
  let directory = match object.get("dir").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()) {
    Some(dir) => resolve_within(&root, dir)?,
    None => root.clone(),
  };
  let entries = fs::read_dir(&directory).map_err(|error| PluginError::execution(format!("could not list directory: {error}")))?;
  let mut items = Vec::new();
  for entry in entries.flatten() {
    let path = entry.path();
    let Ok(file_type) = entry.file_type() else { continue };
    let kind = if file_type.is_dir() {
      "directory"
    } else if file_type.is_file() {
      "file"
    } else if file_type.is_symlink() {
      let Ok(metadata) = fs::metadata(&path) else { continue };
      if metadata.is_dir() { "directory" } else { "file" }
    } else {
      continue;
    };
    items.push(serde_json::json!({
      "name": entry.file_name().to_string_lossy(),
      "path": path.to_string_lossy(),
      "relativePath": rel_path(&root, &path),
      "kind": kind,
    }));
  }
  items.sort_by(|a, b| {
    let kind_order = |kind: &str| if kind == "directory" { 0 } else { 1 };
    kind_order(a["kind"].as_str().unwrap_or("file")).cmp(&kind_order(b["kind"].as_str().unwrap_or("file")))
      .then_with(|| a["name"].as_str().unwrap_or("").to_lowercase().cmp(&b["name"].as_str().unwrap_or("").to_lowercase()))
  });
  Ok(Value::Array(items))
}

fn looks_binary(bytes: &[u8]) -> bool {
  bytes.iter().take(BINARY_SNIFF_BYTES).any(|byte| *byte == 0)
}

fn read_file(input: &Value) -> PluginResult<Value> {
  let object = input_object(input, "files:read")?;
  let cwd = required_str(object, "cwd", "files:read")?;
  let target = required_str(object, "path", "files:read")?;
  let root = normalize_path(&Path::new(cwd).absolutize().unwrap_or_else(|_| PathBuf::from(cwd)));
  let path = resolve_within(&root, target)?;
  let metadata = fs::metadata(&path).map_err(|error| PluginError::execution(format!("could not read file: {error}")))?;
  if metadata.is_dir() {
    return Err(PluginError::execution("Path is a directory, not a file."));
  }
  let size = metadata.len();
  let mut file = fs::File::open(&path).map_err(|error| PluginError::execution(format!("could not read file: {error}")))?;
  let mut bytes = Vec::new();
  use std::io::Read;
  file.by_ref().take(MAX_READ_BYTES as u64).read_to_end(&mut bytes).map_err(|error| PluginError::execution(format!("could not read file: {error}")))?;
  let binary = looks_binary(&bytes);
  let truncated = size > MAX_READ_BYTES as u64;
  Ok(serde_json::json!({
    "path": path.to_string_lossy(),
    "relativePath": rel_path(&root, &path),
    "size": size,
    "binary": binary,
    "truncated": if binary { false } else { truncated },
    "content": if binary { String::new() } else { String::from_utf8_lossy(&bytes).to_string() },
  }))
}

#[derive(Clone, Copy)]
enum Kind { List, Read }
struct FilesCapability { kind: Kind }
impl CapabilityImplementation for FilesCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind { Kind::List => list_files(&context), Kind::Read => read_file(&context) }
    })
  }
}

pub struct FilesPlugin;
impl FilesPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: FILES_PLUGIN_ID.to_string(), name: "Modus Files".to_string(), version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(), description: "Workspace file listing and reading".to_string(), trust_level: TrustLevel::Core,
      provides: CAPABILITIES.iter().map(|capability| modus_plugin_core::CapabilityProvision { capability: (*capability).to_string(), api_version: "1.0.0".to_string(), config: None }).collect(),
      requires: PluginRequirements { modus: ">=0.2.0".to_string(), capabilities: Vec::new(), plugins: Vec::new() }, permissions: PluginPermissions::default(),
    }
  }
}
impl ModusPlugin for FilesPlugin {
  fn manifest(&self) -> PluginManifest { Self::manifest_definition() }
  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES.iter().map(|capability| PluginCapabilityProvider {
      capability_id: (*capability).to_string(), capability_api_version: "1.0.0".to_string(),
      implementation: Arc::new(FilesCapability { kind: if *capability == CAPABILITY_LIST { Kind::List } else { Kind::Read } }),
    }).collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  fn temp_root() -> PathBuf {
    let root = std::env::temp_dir().join(format!("modus-files-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root); fs::create_dir_all(&root).unwrap(); root
  }
  #[test]
  fn list_and_read_workspace_files() {
    let root = temp_root();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/app.ts"), "export const x = 1;\n").unwrap();
    fs::write(root.join("bin.dat"), [1, 0, 2]).unwrap();
    let input = serde_json::json!({"cwd":root.to_string_lossy()});
    let entries = list_files(&input).unwrap().as_array().unwrap().clone();
    assert_eq!(entries[0]["name"], "src");
    let read = read_file(&serde_json::json!({"cwd":root.to_string_lossy(),"path":"src/app.ts"})).unwrap();
    assert_eq!(read["relativePath"], "src/app.ts");
    assert!(read["content"].as_str().unwrap().contains("export const x"));
    let binary = read_file(&serde_json::json!({"cwd":root.to_string_lossy(),"path":"bin.dat"})).unwrap();
    assert_eq!(binary["binary"], true);
    assert!(read_file(&serde_json::json!({"cwd":root.to_string_lossy(),"path":"../x"})).is_err());
    let _ = fs::remove_dir_all(root);
  }
  #[test]
  fn manifest() { assert_eq!(FilesPlugin::manifest_definition().provides.len(), 2); }
}
