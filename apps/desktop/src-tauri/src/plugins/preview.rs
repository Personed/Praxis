use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

pub const PREVIEW_PLUGIN_ID: &str = "@modus/preview";
pub const CAPABILITY_READ: &str = "preview.read";
const CAPABILITIES: [&str; 1] = [CAPABILITY_READ];
const MAX_PREVIEW_BYTES: usize = 50 * 1024 * 1024;
const SNIFF: usize = 16_384;
const BINARY_PAYLOAD_KEY: &str = "__modus_bytes";

fn invalid() -> PluginError {
  PluginError::execution("Invalid IPC payload for preview:read: expected object")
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

fn absolute(path: &Path) -> PathBuf {
  if path.is_absolute() {
    path.to_path_buf()
  } else {
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join(path)
  }
}

fn resolve_within(root: &Path, target: &str) -> PluginResult<PathBuf> {
  let root = normalize_path(&absolute(root));
  let raw = Path::new(target);
  let candidate = if raw.is_absolute() { raw.to_path_buf() } else { root.join(raw) };
  let candidate = normalize_path(&candidate);
  if candidate != root && !candidate.starts_with(&root) {
    return Err(PluginError::execution("Refusing to access a path outside the workspace."));
  }
  Ok(candidate)
}

fn rel_path(root: &Path, path: &Path) -> String {
  path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

fn starts_with(bytes: &[u8], prefix: &[u8]) -> bool {
  bytes.len() >= prefix.len() && &bytes[..prefix.len()] == prefix
}

fn ascii_includes(bytes: &[u8], needle: &[u8]) -> bool {
  let limit = bytes.len().min(SNIFF);
  !needle.is_empty() && bytes[..limit].windows(needle.len()).any(|window| window == needle)
}

fn image_mime(bytes: &[u8]) -> &'static str {
  if starts_with(bytes, &[0x89, 0x50, 0x4e, 0x47]) {
    "image/png"
  } else if starts_with(bytes, &[0xff, 0xd8, 0xff]) {
    "image/jpeg"
  } else if starts_with(bytes, &[0x47, 0x49, 0x46, 0x38]) {
    "image/gif"
  } else if starts_with(bytes, b"RIFF") && bytes.len() >= 12 && &bytes[8..12] == b"WEBP" {
    "image/webp"
  } else if starts_with(bytes, b"BM") {
    "image/bmp"
  } else {
    "application/octet-stream"
  }
}

fn detect_preview_kind(bytes: &[u8]) -> &'static str {
  if starts_with(bytes, b"%PDF-") {
    "pdf"
  } else if image_mime(bytes) != "application/octet-stream" {
    "image"
  } else if starts_with(bytes, &[0xd0, 0xcf, 0x11, 0xe0]) {
    "unsupported"
  } else if starts_with(bytes, &[0x50, 0x4b, 0x03, 0x04]) || starts_with(bytes, &[0x50, 0x4b, 0x05, 0x06]) {
    if ascii_includes(bytes, b"word/") {
      "docx"
    } else if ascii_includes(bytes, b"xl/") {
      "xlsx"
    } else if ascii_includes(bytes, b"ppt/") {
      "pptx"
    } else {
      "unsupported"
    }
  } else {
    "unsupported"
  }
}

fn mime_for_preview(kind: &str, bytes: &[u8]) -> &'static str {
  match kind {
    "pdf" => "application/pdf",
    "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "image" => image_mime(bytes),
    _ => "application/octet-stream",
  }
}

fn read_preview(input: &Value) -> PluginResult<Value> {
  let Some(object) = input.as_object() else { return Err(invalid()) };
  let cwd = object.get("cwd").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()).ok_or_else(invalid)?;
  let target = object.get("path").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()).ok_or_else(invalid)?;
  let root_input = normalize_path(&absolute(Path::new(cwd)));
  let path = resolve_within(&root_input, target)?;
  let metadata = fs::metadata(&path).map_err(|error| PluginError::execution(format!("could not read preview: {error}")))?;
  if metadata.is_dir() {
    return Err(PluginError::execution("Path is a directory, not a file."));
  }
  if metadata.len() > MAX_PREVIEW_BYTES as u64 {
    return Err(PluginError::execution(format!("File too large for in-app preview (limit {MAX_PREVIEW_BYTES} bytes).")));
  }
  let mut bytes = Vec::new();
  fs::File::open(&path)
    .map_err(|error| PluginError::execution(format!("could not read preview: {error}")))?
    .take(MAX_PREVIEW_BYTES as u64 + 1)
    .read_to_end(&mut bytes)
    .map_err(|error| PluginError::execution(format!("could not read preview: {error}")))?;
  if bytes.len() > MAX_PREVIEW_BYTES {
    return Err(PluginError::execution(format!("File too large for in-app preview (limit {MAX_PREVIEW_BYTES} bytes).")));
  }
  let kind = detect_preview_kind(&bytes);
  Ok(serde_json::json!({
    "path": path.to_string_lossy(),
    "relativePath": rel_path(&root_input, &path),
    "size": bytes.len(),
    "previewKind": kind,
    "mime": mime_for_preview(kind, &bytes),
    "bytes": { BINARY_PAYLOAD_KEY: BASE64.encode(bytes) },
  }))
}

struct PreviewCapability;
impl CapabilityImplementation for PreviewCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { read_preview(&context) })
  }
}

pub struct PreviewPlugin;
impl PreviewPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: PREVIEW_PLUGIN_ID.to_string(),
      name: "Modus Preview".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Workspace binary preview reading and authoritative kind detection".to_string(),
      trust_level: TrustLevel::Core,
      provides: CAPABILITIES.iter().map(|capability| modus_plugin_core::CapabilityProvision {
        capability: (*capability).to_string(), api_version: "1.0.0".to_string(), config: None,
      }).collect(),
      requires: PluginRequirements { modus: ">=0.2.0".to_string(), capabilities: Vec::new(), plugins: Vec::new() },
      permissions: PluginPermissions::default(),
    }
  }
}
impl ModusPlugin for PreviewPlugin {
  fn manifest(&self) -> PluginManifest { Self::manifest_definition() }
  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    vec![PluginCapabilityProvider {
      capability_id: CAPABILITY_READ.to_string(), capability_api_version: "1.0.0".to_string(), implementation: Arc::new(PreviewCapability),
    }]
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  fn zip_with_part(part: &str) -> Vec<u8> {
    let mut bytes = vec![0x50, 0x4b, 0x03, 0x04];
    bytes.extend_from_slice(part.as_bytes());
    bytes
  }
  #[test]
  fn detects_preview_kinds_from_magic_and_parts() {
    assert_eq!(detect_preview_kind(b"%PDF-1.7"), "pdf");
    assert_eq!(detect_preview_kind(&[0x89, 0x50, 0x4e, 0x47]), "image");
    assert_eq!(detect_preview_kind(&zip_with_part("word/document.xml")), "docx");
    assert_eq!(detect_preview_kind(&zip_with_part("xl/workbook.xml")), "xlsx");
    assert_eq!(detect_preview_kind(&zip_with_part("ppt/presentation.xml")), "pptx");
    assert_eq!(detect_preview_kind(&[0xd0, 0xcf, 0x11, 0xe0]), "unsupported");
  }
  #[test]
  fn reads_preview_with_binary_sentinel() {
    let root = std::env::temp_dir().join(format!("modus-preview-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("a.png"), [0x89, 0x50, 0x4e, 0x47, 1]).unwrap();
    let result = read_preview(&serde_json::json!({"cwd":root.to_string_lossy(),"path":"a.png"})).unwrap();
    assert_eq!(result["previewKind"], "image");
    assert_eq!(result["mime"], "image/png");
    assert_eq!(result["size"], 5);
    assert!(!result["bytes"][BINARY_PAYLOAD_KEY].as_str().unwrap().is_empty());
    assert!(read_preview(&serde_json::json!({"cwd":root.to_string_lossy(),"path":"../x"})).is_err());
    let _ = fs::remove_dir_all(root);
  }
  #[test]
  fn manifest() { assert_eq!(PreviewPlugin::manifest_definition().provides.len(), 1); }
}
