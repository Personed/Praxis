use arboard::{Clipboard, ImageData};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::borrow::Cow;
use std::fs;
use std::sync::Arc;

pub const IMAGE_TOOLS_PLUGIN_ID: &str = "@modus/image-tools";
pub const CAPABILITY_WRITE_IMAGE: &str = "clipboard.write-image";
pub const CAPABILITY_SAVE_IMAGE: &str = "dialog.save-image";
pub const BINARY_PAYLOAD_KEY: &str = "__modus_bytes";

const CAPABILITIES: [&str; 2] = [CAPABILITY_WRITE_IMAGE, CAPABILITY_SAVE_IMAGE];
const MAX_PNG_BYTES: usize = 50_000_000;

fn invalid_input(message: impl Into<String>) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for image tool: {}", message.into()))
}

fn utf16_len(value: &str) -> usize {
  value.encode_utf16().count()
}

fn truncate_utf16(value: &str, max_units: usize) -> String {
  let mut units = 0;
  let mut end = value.len();
  for (index, character) in value.char_indices() {
    let width = character.len_utf16();
    if units + width > max_units {
      end = index;
      break;
    }
    units += width;
  }
  value[..end].to_string()
}

pub fn default_png_name(name: Option<&str>) -> String {
  let trimmed = name.unwrap_or("").trim();
  let base = if trimmed.is_empty() { "image" } else { trimmed };
  let sanitized = base
    .chars()
    .map(|character| match character {
      '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\r' | '\n' | '\t' => '_',
      _ => character,
    })
    .collect::<String>();
  let base = truncate_utf16(&sanitized, 120);
  if base.to_ascii_lowercase().ends_with(".png") {
    base
  } else {
    format!("{base}.png")
  }
}

fn png_filter_name(locale: Option<&str>) -> &'static str {
  let normalized = locale.unwrap_or("").trim().to_lowercase().replace('_', "-");
  if normalized.starts_with("pt") {
    "Imagem PNG"
  } else {
    "PNG Image"
  }
}

fn decode_binary_value(value: &Value) -> Result<Vec<u8>, PluginError> {
  if let Some(encoded) = value.get(BINARY_PAYLOAD_KEY).and_then(Value::as_str) {
    return BASE64
      .decode(encoded)
      .map_err(|_| invalid_input("png bytes required"));
  }
  let Some(items) = value.as_array() else {
    return Err(invalid_input("png bytes required"));
  };
  let mut bytes = Vec::with_capacity(items.len());
  for item in items {
    let Some(byte) = item.as_u64().filter(|byte| *byte <= u8::MAX as u64) else {
      return Err(invalid_input("png bytes required"));
    };
    bytes.push(byte as u8);
  }
  Ok(bytes)
}

fn png_bytes(input: &Value) -> PluginResult<Vec<u8>> {
  let Some(value) = input.get("png") else {
    return Err(invalid_input("png bytes required"));
  };
  let bytes = decode_binary_value(value)?;
  if bytes.is_empty() || bytes.len() > MAX_PNG_BYTES {
    return Err(invalid_input("png bytes required"));
  }
  Ok(bytes)
}

fn save_input(input: &Value) -> PluginResult<(Vec<u8>, Option<String>, Option<String>)> {
  let Some(object) = input.as_object() else {
    return Err(invalid_input("object expected"));
  };
  let png = png_bytes(input)?;
  let default_name = match object.get("defaultName") {
    None => None,
    Some(value) => {
      let Some(raw) = value.as_str() else {
        return Err(invalid_input("defaultName must be a string"));
      };
      let trimmed = raw.trim();
      if trimmed.is_empty() || utf16_len(trimmed) > 200 {
        return Err(invalid_input("defaultName must be a string"));
      }
      Some(trimmed.to_string())
    }
  };
  let locale = object
    .get("locale")
    .and_then(Value::as_str)
    .map(str::to_string);
  Ok((png, default_name, locale))
}

fn decode_png_rgba(png: &[u8]) -> PluginResult<(usize, usize, Vec<u8>)> {
  let decoded = image::load_from_memory_with_format(png, image::ImageFormat::Png)
    .map_err(|_| PluginError::execution("Invalid image data."))?;
  let rgba = decoded.to_rgba8();
  let width = rgba.width() as usize;
  let height = rgba.height() as usize;
  if width == 0 || height == 0 {
    return Err(PluginError::execution("Invalid image data."));
  }
  Ok((width, height, rgba.into_raw()))
}

fn write_clipboard_image(input: &Value) -> PluginResult<Value> {
  let png = png_bytes(input)?;
  let (width, height, bytes) = decode_png_rgba(&png)?;
  let mut clipboard = Clipboard::new()
    .map_err(|error| PluginError::execution(format!("clipboard unavailable: {error}")))?;
  clipboard
    .set_image(ImageData {
      width,
      height,
      bytes: Cow::Owned(bytes),
    })
    .map_err(|error| PluginError::execution(format!("could not write image to clipboard: {error}")))?;
  Ok(Value::Null)
}

fn save_image_dialog(input: &Value) -> PluginResult<Value> {
  let (png, default_name, locale) = save_input(input)?;
  let file_name = default_png_name(default_name.as_deref());
  let filter_name = png_filter_name(locale.as_deref());
  let Some(path) = rfd::FileDialog::new()
    .set_file_name(file_name)
    .add_filter(filter_name, &["png"])
    .save_file()
  else {
    return Ok(serde_json::json!({ "saved": false }));
  };
  fs::write(&path, png)
    .map_err(|error| PluginError::execution(format!("could not save image: {error}")))?;
  Ok(serde_json::json!({
    "saved": true,
    "path": path.to_string_lossy(),
  }))
}

#[derive(Clone, Copy)]
enum ImageToolsCapabilityKind {
  WriteImage,
  SaveImage,
}

struct ImageToolsCapability {
  kind: ImageToolsCapabilityKind,
}

impl CapabilityImplementation for ImageToolsCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        ImageToolsCapabilityKind::WriteImage => write_clipboard_image(&context),
        ImageToolsCapabilityKind::SaveImage => save_image_dialog(&context),
      }
    })
  }
}

pub struct ImageToolsPlugin;

impl ImageToolsPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: IMAGE_TOOLS_PLUGIN_ID.to_string(),
      name: "Modus Image Tools".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "PNG clipboard writes and native image save dialog".to_string(),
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

impl ModusPlugin for ImageToolsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| {
        let kind = match *capability {
          CAPABILITY_WRITE_IMAGE => ImageToolsCapabilityKind::WriteImage,
          CAPABILITY_SAVE_IMAGE => ImageToolsCapabilityKind::SaveImage,
          _ => unreachable!("unmapped image tools capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(ImageToolsCapability { kind }),
        }
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const PNG_1X1_BASE64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

  #[test]
  fn binary_payload_accepts_base64_sentinel_and_byte_arrays() {
    let png = BASE64.decode(PNG_1X1_BASE64).unwrap();
    let sentinel = serde_json::json!({ BINARY_PAYLOAD_KEY: PNG_1X1_BASE64 });
    assert_eq!(decode_binary_value(&sentinel).unwrap(), png);

    let array = serde_json::json!([137, 80, 78, 71]);
    assert_eq!(decode_binary_value(&array).unwrap(), vec![137, 80, 78, 71]);
    assert!(decode_binary_value(&serde_json::json!({"0": 137})).is_err());
    assert!(decode_binary_value(&serde_json::json!([256])).is_err());
  }

  #[test]
  fn png_input_enforces_non_empty_and_size_cap() {
    assert!(png_bytes(&serde_json::json!({ "png": [] })).is_err());
    assert!(png_bytes(&serde_json::json!({ "png": [1, 2, 3] })).is_ok());
    assert!(png_bytes(&serde_json::json!({})).is_err());
  }

  #[test]
  fn decodes_valid_png_dimensions() {
    let png = BASE64.decode(PNG_1X1_BASE64).unwrap();
    let (width, height, bytes) = decode_png_rgba(&png).unwrap();
    assert_eq!((width, height), (1, 1));
    assert_eq!(bytes.len(), 4);
    assert!(decode_png_rgba(b"not a png").is_err());
  }

  #[test]
  fn default_png_name_matches_electron_sanitization() {
    assert_eq!(default_png_name(None), "image.png");
    assert_eq!(default_png_name(Some("  chart  ")), "chart.png");
    assert_eq!(default_png_name(Some("already.PNG")), "already.PNG");
    assert_eq!(default_png_name(Some("a/b:c*d?e")), "a_b_c_d_e.png");
    assert_eq!(truncate_utf16(&"x".repeat(200), 120).len(), 120);
  }

  #[test]
  fn save_input_trims_default_name_and_reads_locale() {
    let (png, name, locale) = save_input(&serde_json::json!({
      "png": [1],
      "defaultName": "  image  ",
      "locale": "pt-BR",
      "extra": "ignored like z.object",
    }))
    .unwrap();
    assert_eq!(png, vec![1]);
    assert_eq!(name.as_deref(), Some("image"));
    assert_eq!(locale.as_deref(), Some("pt-BR"));
    assert_eq!(png_filter_name(locale.as_deref()), "Imagem PNG");
    assert_eq!(png_filter_name(Some("zh-CN")), "PNG Image");
  }

  #[test]
  fn manifest_exposes_image_tool_capabilities() {
    let manifest = ImageToolsPlugin::manifest_definition();
    let provided = manifest
      .provides
      .iter()
      .map(|provision| provision.capability.as_str())
      .collect::<Vec<_>>();
    assert_eq!(provided, CAPABILITIES);
  }
}
