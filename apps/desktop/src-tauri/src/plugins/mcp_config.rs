use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::{Map, Value};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use super::agent_event_page::js_type_name;
use super::js_json::{self, JsObject, JsValue, utf16};

pub const MCP_CONFIG_PLUGIN_ID: &str = "@modus/mcp-config";
pub const CAPABILITY_ENTRY: &str = "mcp.entry";
pub const CAPABILITY_DELETE: &str = "mcp.delete";
pub const CAPABILITY_SET_ENABLED: &str = "mcp.set-enabled";
pub const CAPABILITY_UPSERT: &str = "mcp.upsert";
pub const CAPABILITY_SYNC: &str = "mcp.sync";
pub const CAPABILITY_APPROVE: &str = "mcp.approve";
const CAPABILITIES: [&str; 6] =
  [CAPABILITY_ENTRY, CAPABILITY_DELETE, CAPABILITY_SET_ENABLED, CAPABILITY_UPSERT, CAPABILITY_SYNC, CAPABILITY_APPROVE];
const DELETE_CHANNEL: &str = "mcp:delete";
const SET_ENABLED_CHANNEL: &str = "mcp:set-enabled";
const UPSERT_CHANNEL: &str = "mcp:upsert";
/// Sidecar channels: live MCP connections, mcp.json parsing and the trust store stay in
/// TypeScript; they receive the raw files Rust read under `CONFIG_WRITE_LOCK`.
const RECONCILE_CHANNEL: &str = "mcp:reconcile";
const APPROVE_RECONCILE_CHANNEL: &str = "mcp:approve-reconcile";
const UPSERT_APPLIED_CHANNEL: &str = "mcp:upsert-applied";

/// Serializes every Rust access to mcp.json files (writes and reads) so in-place
/// truncate+write is never observed half-done by another Rust reader or writer.
static CONFIG_WRITE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn lock_mcp_config() -> std::sync::MutexGuard<'static, ()> {
  CONFIG_WRITE_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Monotonic per-read sequence; the sidecar keeps the highest `seq` seen per file.
static CONFIG_READ_SEQ: AtomicU64 = AtomicU64::new(0);

/// Raw state of each candidate mcp.json (`mcpConfigPaths` order) for the sidecar's
/// `loadMcpConfigFiles`. The caller must hold `lock_mcp_config()`.
fn config_file_states(cwd: &Path, home: &Path) -> Value {
  Value::Array(
    mcp_config_paths(cwd, home)
      .iter()
      .map(|path| {
        let seq = CONFIG_READ_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
        let mut state = Map::new();
        state.insert("path".into(), Value::String(path.to_string_lossy().into_owned()));
        state.insert("seq".into(), Value::from(seq));
        let exists = path.exists();
        state.insert("exists".into(), Value::Bool(exists));
        if exists {
          match fs::read(path) {
            Ok(bytes) => {
              state.insert("text".into(), Value::String(String::from_utf8_lossy(&bytes).into_owned()));
            }
            Err(error) => {
              state.insert("readError".into(), Value::String(node_fs_error(&error, "open", Some(path))));
            }
          }
        }
        Value::Object(state)
      })
      .collect(),
  )
}

/// The renderer argument as the sidecar would have received it (missing stays `undefined`).
fn forwarded_input(context: &Value) -> Value {
  context.get("input").cloned().unwrap_or_else(|| serde_json::json!({ "__modus_undefined": true }))
}

/// Snapshot for a not-yet-validated cwd; the sidecar validates it first and keeps its errors.
fn snapshot_for(cwd: Option<&str>) -> Value {
  cwd.map_or(Value::Null, |cwd| {
    let _guard = lock_mcp_config();
    config_file_states(Path::new(js_trim(cwd)), &home_dir())
  })
}

fn run_sync(context: &Value) -> PluginResult<Value> {
  let input = forwarded_input(context);
  let files = snapshot_for(input.as_str());
  super::sidecar_rpc::invoke(RECONCILE_CHANNEL, vec![input, files])
}

fn run_approve(context: &Value) -> PluginResult<Value> {
  let input = forwarded_input(context);
  let files = snapshot_for(input.get("cwd").and_then(Value::as_str));
  super::sidecar_rpc::invoke(APPROVE_RECONCILE_CHANNEL, vec![input, files])
}

struct McpSyncCapability;

impl CapabilityImplementation for McpSyncCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { super::sidecar_rpc::run_blocking(move || run_sync(&context)).await })
  }
}

struct McpApproveCapability;

impl CapabilityImplementation for McpApproveCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { super::sidecar_rpc::run_blocking(move || run_approve(&context)).await })
  }
}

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
        let ends_in_name = matches!(normalized.components().next_back(), Some(Component::Normal(_)));
        if ends_in_name {
          normalized.pop();
        } else if !normalized.has_root() {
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
  let _guard = lock_mcp_config();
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
      description: "Raw MCP configuration entry lookup, mcp.json writes and locked reads for reconciliation".to_string(),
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
    let provider = |capability: &str, implementation: Arc<dyn CapabilityImplementation>| PluginCapabilityProvider {
      capability_id: capability.to_string(),
      capability_api_version: "1.0.0".to_string(),
      implementation,
    };
    vec![
      provider(CAPABILITY_ENTRY, Arc::new(McpEntryCapability)),
      provider(CAPABILITY_DELETE, Arc::new(McpDeleteCapability)),
      provider(CAPABILITY_SET_ENABLED, Arc::new(McpSetEnabledCapability)),
      provider(CAPABILITY_UPSERT, Arc::new(McpUpsertCapability)),
      provider(CAPABILITY_SYNC, Arc::new(McpSyncCapability)),
      provider(CAPABILITY_APPROVE, Arc::new(McpApproveCapability)),
    ]
  }
}

// ---- mcp:delete / mcp:set-enabled persistence -------------------------------
// Ports `removeMcpServerEntry` / `setMcpServerEnabledEntry` from `mcp-config.ts`.
// Live server reconciliation (`syncWorkspaceMcp`) stays in the sidecar: a successful
// edit is followed by `mcp:reconcile` with the files read back under the same lock.

/// JavaScript `String.prototype.trim` (WhiteSpace + LineTerminator, no U+0085).
fn js_trim(text: &str) -> &str {
  text.trim_matches(|character: char| {
    matches!(
      character,
      '\u{9}' | '\u{A}' | '\u{B}' | '\u{C}' | '\u{D}' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}'
        | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
  })
}

fn js_string_to_number(text: &str) -> f64 {
  let text = js_trim(text);
  if text.is_empty() {
    return 0.0;
  }
  let radix = match text.get(..2) {
    Some("0x" | "0X") => Some(16),
    Some("0o" | "0O") => Some(8),
    Some("0b" | "0B") => Some(2),
    _ => None,
  };
  if let Some(radix) = radix {
    let body = &text[2..];
    if body.is_empty() || !body.chars().all(|character| character.is_digit(radix)) {
      return f64::NAN;
    }
    return body.chars().fold(0.0, |value, character| value * f64::from(radix) + f64::from(character.to_digit(radix).unwrap_or(0)));
  }
  let unsigned = text.strip_prefix(['+', '-']).unwrap_or(text);
  if unsigned == "Infinity" {
    return if text.starts_with('-') { f64::NEG_INFINITY } else { f64::INFINITY };
  }
  if !unsigned.starts_with(|character: char| character.is_ascii_digit() || character == '.')
    || !unsigned.chars().all(|character| character.is_ascii_digit() || matches!(character, '.' | 'e' | 'E' | '+' | '-'))
  {
    return f64::NAN;
  }
  text.parse::<f64>().unwrap_or(f64::NAN)
}

fn js_to_string(value: &Value) -> String {
  match value {
    Value::Null => "null".to_string(),
    Value::Bool(flag) => flag.to_string(),
    Value::Number(number) => number.as_f64().map_or_else(|| number.to_string(), js_json::number_to_string),
    Value::String(text) => text.clone(),
    Value::Array(items) => items
      .iter()
      .map(|item| if item.is_null() { String::new() } else { js_to_string(item) })
      .collect::<Vec<_>>()
      .join(","),
    Value::Object(_) => "[object Object]".to_string(),
  }
}

fn js_to_number(value: &Value) -> f64 {
  match value {
    Value::Null => 0.0,
    Value::Bool(flag) => f64::from(u8::from(*flag)),
    Value::Number(number) => number.as_f64().unwrap_or(f64::NAN),
    Value::String(text) => js_string_to_number(text),
    Value::Array(_) => js_string_to_number(&js_to_string(value)),
    Value::Object(_) => f64::NAN,
  }
}

/// Zod `nonEmptyString` (`z.string().trim().min(1)`), including the length
/// check Zod still runs after a type failure on values with a `length`.
fn zod_non_empty_string(value: Option<&Value>, issues: &mut Vec<String>) -> Option<String> {
  let too_small = match value {
    Some(Value::String(text)) => {
      let trimmed = js_trim(text);
      if !trimmed.is_empty() {
        return Some(trimmed.to_string());
      }
      issues.push("Too small: expected string to have >=1 characters".to_string());
      return None;
    }
    None => {
      issues.push("Invalid input: expected string, received undefined".to_string());
      return None;
    }
    Some(Value::Array(items)) => items.is_empty().then_some("Too small: expected array to have >=1 items"),
    Some(Value::Object(object)) => object
      .get("length")
      .filter(|length| {
        let length = js_to_number(length);
        length.is_nan() || length < 1.0
      })
      .map(|_| "Too small: expected unknown to be >=1"),
    Some(_) => None,
  };
  issues.push(format!("Invalid input: expected string, received {}", js_type_name(value.unwrap_or(&Value::Null))));
  if let Some(issue) = too_small {
    issues.push(issue.to_string());
  }
  None
}

fn zod_boolean(value: Option<&Value>, issues: &mut Vec<String>) -> Option<bool> {
  match value {
    Some(Value::Bool(flag)) => Some(*flag),
    other => {
      issues.push(format!("Invalid input: expected boolean, received {}", other.map_or("undefined", js_type_name)));
      None
    }
  }
}

struct EntryEdit {
  cwd: String,
  name: String,
  enabled: Option<bool>,
}

/// `parseIpcInput(mcpServerNameSchema | mcpSetEnabledSchema, input, channel)`.
fn parse_entry_edit(context: &Value, channel: &str, with_enabled: bool) -> PluginResult<EntryEdit> {
  let input = context.get("input");
  let mut issues = Vec::new();
  let parsed = match input {
    Some(Value::Object(object)) => {
      let cwd = zod_non_empty_string(object.get("cwd"), &mut issues);
      let name = zod_non_empty_string(object.get("name"), &mut issues);
      let enabled = if with_enabled { zod_boolean(object.get("enabled"), &mut issues).map(Some) } else { Some(None) };
      cwd.zip(name).zip(enabled).map(|((cwd, name), enabled)| EntryEdit { cwd, name, enabled })
    }
    other => {
      issues.push(format!("Invalid input: expected object, received {}", other.map_or("undefined", js_type_name)));
      None
    }
  };
  match parsed {
    Some(parsed) if issues.is_empty() => Ok(parsed),
    _ => Err(PluginError::execution(format!("Invalid IPC payload for {channel}: {}", issues.join(", ")))),
  }
}

/// Node `fs` error text (`CODE: description, syscall 'path'`) for common errnos.
fn node_fs_error(error: &std::io::Error, syscall: &str, path: Option<&Path>) -> String {
  #[cfg(unix)]
  let code = match error.raw_os_error() {
    Some(1) => Some(("EPERM", "operation not permitted")),
    Some(2) => Some(("ENOENT", "no such file or directory")),
    Some(5) => Some(("EIO", "i/o error")),
    Some(13) => Some(("EACCES", "permission denied")),
    Some(16) => Some(("EBUSY", "resource busy or locked")),
    Some(17) => Some(("EEXIST", "file already exists")),
    Some(20) => Some(("ENOTDIR", "not a directory")),
    Some(21) => Some(("EISDIR", "illegal operation on a directory")),
    Some(24) => Some(("EMFILE", "too many open files")),
    Some(28) => Some(("ENOSPC", "no space left on device")),
    Some(30) => Some(("EROFS", "read-only file system")),
    _ => None,
  };
  #[cfg(windows)]
  let code = match error.raw_os_error() {
    Some(2 | 3) => Some(("ENOENT", "no such file or directory")),
    Some(5) => Some(("EPERM", "operation not permitted")),
    Some(19) => Some(("EROFS", "read-only file system")),
    Some(32 | 33) => Some(("EBUSY", "resource busy or locked")),
    Some(112) => Some(("ENOSPC", "no space left on device")),
    _ => None,
  };
  #[cfg(not(any(unix, windows)))]
  let code: Option<(&str, &str)> = None;
  let Some((code, description)) = code else {
    return error.to_string();
  };
  match path {
    Some(path) => format!("{code}: {description}, {syscall} '{}'", path.to_string_lossy()),
    None => format!("{code}: {description}, {syscall}"),
  }
}

/// TS `readMcpDocument`: parsed objects/arrays stay as-is, other JSON becomes `{}`.
fn read_js_document(path: &Path) -> Result<JsValue, String> {
  if !path.exists() {
    let mut doc = JsObject::default();
    doc.set(utf16("mcpServers"), JsValue::Object(JsObject::default()));
    return Ok(JsValue::Object(doc));
  }
  let mut bytes = Vec::new();
  fs::File::open(path)
    .map_err(|error| node_fs_error(&error, "open", Some(path)))?
    .read_to_end(&mut bytes)
    .map_err(|error| node_fs_error(&error, "read", None))?;
  match js_json::parse(&String::from_utf8_lossy(&bytes)) {
    Ok(value @ (JsValue::Object(_) | JsValue::Array(_))) => Ok(value),
    Ok(_) => Ok(JsValue::Object(JsObject::default())),
    Err(message) => Err(format!(
      "{} contains invalid JSON ({message}). Fix it before editing servers here.",
      path.to_string_lossy()
    )),
  }
}

fn js_as_record(value: Option<&JsValue>) -> Option<&JsObject> {
  match value {
    Some(JsValue::Object(object)) => Some(object),
    _ => None,
  }
}

fn js_server_map_key(record: &JsObject) -> Option<&'static str> {
  if js_as_record(js_as_record(record.get(&utf16("mcp"))).and_then(|mcp| mcp.get(&utf16("servers")))).is_some() {
    return Some("mcp.servers");
  }
  for key in ["servers", "mcpServers", "mcp_servers"] {
    if js_as_record(record.get(&utf16(key))).is_some() {
      return Some(key);
    }
  }
  let looks_like_server_map = record.values().any(|value| {
    js_as_record(Some(value)).is_some_and(|server| {
      matches!(server.get(&utf16("command")), Some(JsValue::String(_))) || matches!(server.get(&utf16("url")), Some(JsValue::String(_)))
    })
  });
  looks_like_server_map.then_some("")
}

/// TS `editableServerMap`: the existing server map, else a new `mcpServers: {}`.
/// Array documents get a map JS would attach as an unserialized property: `None`.
fn editable_server_map(doc: &mut JsValue) -> Option<&mut JsObject> {
  let JsValue::Object(record) = doc else {
    return None;
  };
  let key = js_server_map_key(record);
  let map = match key {
    Some("mcp.servers") => record.get_mut(&utf16("mcp")).and_then(|mcp| match mcp {
      JsValue::Object(mcp) => mcp.get_mut(&utf16("servers")),
      _ => None,
    }),
    Some("") => return Some(record),
    Some(key) => record.get_mut(&utf16(key)),
    None => {
      record.set(utf16("mcpServers"), JsValue::Object(JsObject::default()));
      record.get_mut(&utf16("mcpServers"))
    }
  };
  match map {
    Some(JsValue::Object(map)) => Some(map),
    _ => None,
  }
}

/// `typeof map[name] === "object" && map[name] !== null`, including the
/// inherited `Object.prototype` that a missing `__proto__` key resolves to.
fn has_editable_entry(doc: &mut JsValue, name: &[u16]) -> bool {
  match editable_server_map(doc).and_then(|map| map.get(name)) {
    Some(JsValue::Object(_) | JsValue::Array(_)) => true,
    Some(_) => false,
    None => name == utf16("__proto__"),
  }
}

/// Source file of TS `findRawMcpEntry` (highest precedence first, unreadable files skipped).
fn find_entry_source(cwd: &Path, name: &[u16], home: &Path) -> Option<PathBuf> {
  mcp_config_paths(cwd, home).into_iter().rev().find(|path| {
    path.exists() && read_js_document(path).is_ok_and(|mut doc| has_editable_entry(&mut doc, name))
  })
}

/// `writeFileSync(path, JSON.stringify(doc, null, 2) + "\n")`: truncate + write in place
/// (follows symlinks, keeps inode/mode/owner). All mcp.json writers hold `CONFIG_WRITE_LOCK`.
fn write_js_document(path: &Path, doc: &JsValue) -> Result<(), String> {
  if let Some(parent) = path.parent() {
    fs::create_dir_all(parent).map_err(|error| node_fs_error(&error, "mkdir", Some(parent)))?;
  }
  let mut file = fs::File::create(path).map_err(|error| node_fs_error(&error, "open", Some(path)))?;
  file
    .write_all(format!("{}\n", js_json::stringify_pretty(doc)).as_bytes())
    .map_err(|error| node_fs_error(&error, "write", None))
}

/// Returns the post-write `config_file_states`, read before the lock is released.
fn edit_entry(edit: &EntryEdit, home: &Path) -> Result<Value, String> {
  let _guard = lock_mcp_config();
  let name = utf16(&edit.name);
  let cwd = Path::new(&edit.cwd);
  let Some(source) = find_entry_source(cwd, &name, home) else {
    return Err(format!("No editable entry found for \"{}\".", edit.name));
  };
  let mut doc = read_js_document(&source)?;
  if let Some(map) = editable_server_map(&mut doc) {
    match edit.enabled {
      None => map.remove(&name),
      Some(enabled) => {
        if let Some(JsValue::Object(entry)) = map.get_mut(&name) {
          entry.remove(&utf16("enabled"));
          if enabled {
            entry.remove(&utf16("disabled"));
          } else {
            entry.set(utf16("disabled"), JsValue::Bool(true));
          }
        }
      }
    }
  }
  write_js_document(&source, &doc)?;
  Ok(config_file_states(cwd, home))
}

fn run_entry_edit(context: &Value, channel: &str, with_enabled: bool) -> PluginResult<Value> {
  let edit = parse_entry_edit(context, channel, with_enabled)?;
  let files = edit_entry(&edit, &home_dir()).map_err(PluginError::execution)?;
  super::sidecar_rpc::invoke(RECONCILE_CHANNEL, vec![Value::String(edit.cwd), files])
}

struct McpDeleteCapability;

impl CapabilityImplementation for McpDeleteCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { super::sidecar_rpc::run_blocking(move || run_entry_edit(&context, DELETE_CHANNEL, false)).await })
  }
}

struct McpSetEnabledCapability;

impl CapabilityImplementation for McpSetEnabledCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { super::sidecar_rpc::run_blocking(move || run_entry_edit(&context, SET_ENABLED_CHANNEL, true)).await })
  }
}

// ---- mcp:upsert -------------------------------------------------------------
// Ports `mcpUpsertSchema` + `upsertMcpServerEntry`. Trust approval and live
// reconciliation stay in the sidecar (`mcp:upsert-applied`), which never writes mcp.json.

/// Zod issues; `aborted` mirrors Zod v4 non-continuable issues (type/enum) that skip refinements.
#[derive(Default)]
struct ZodIssues {
  messages: Vec<String>,
  aborted: bool,
}

impl ZodIssues {
  fn abort(&mut self, message: String) {
    self.messages.push(message);
    self.aborted = true;
  }

  fn merge(&mut self, other: ZodIssues) {
    self.messages.extend(other.messages);
    self.aborted |= other.aborted;
  }
}

enum JsLength<'a> {
  Text(&'a str),
  Items(usize),
  Unknown(f64),
}

/// Zod's `_whenHasLength`: length checks also run after a type failure.
fn js_length(value: Option<&Value>) -> Option<JsLength<'_>> {
  match value? {
    Value::String(text) => Some(JsLength::Text(text)),
    Value::Array(items) => Some(JsLength::Items(items.len())),
    Value::Object(object) => object.get("length").map(|length| JsLength::Unknown(js_to_number(length))),
    _ => None,
  }
}

fn zod_max(value: Option<&Value>, maximum: usize, issues: &mut ZodIssues) {
  let message = match js_length(value) {
    Some(JsLength::Text(text)) => {
      let units = text.encode_utf16().count();
      let length = if units > maximum { text.chars().count() } else { units };
      (length > maximum).then(|| format!("Too big: expected string to have <={maximum} characters"))
    }
    Some(JsLength::Items(length)) => (length > maximum).then(|| format!("Too big: expected array to have <={maximum} items")),
    Some(JsLength::Unknown(length)) => (length.is_nan() || length > maximum as f64).then(|| format!("Too big: expected unknown to be <={maximum}")),
    None => None,
  };
  issues.messages.extend(message);
}

fn zod_min(value: Option<&Value>, minimum: usize, issues: &mut ZodIssues) {
  let message = match js_length(value) {
    Some(JsLength::Text(text)) => {
      let units = text.encode_utf16().count();
      let length = if units >= minimum && units < minimum * 2 { text.chars().count() } else { units };
      (length < minimum).then(|| format!("Too small: expected string to have >={minimum} characters"))
    }
    Some(JsLength::Items(length)) => (length < minimum).then(|| format!("Too small: expected array to have >={minimum} items")),
    Some(JsLength::Unknown(length)) => (length.is_nan() || length < minimum as f64).then(|| format!("Too small: expected unknown to be >={minimum}")),
    None => None,
  };
  issues.messages.extend(message);
}

fn received(value: Option<&Value>) -> &'static str {
  value.map_or("undefined", js_type_name)
}

fn zod_string<'a>(value: Option<&'a Value>, issues: &mut ZodIssues) -> Option<&'a str> {
  match value {
    Some(Value::String(text)) => Some(text),
    other => {
      issues.abort(format!("Invalid input: expected string, received {}", received(other)));
      None
    }
  }
}

/// `z.string().trim()` + optional `.min()` / `.max()` (in that order).
fn zod_trimmed_string(value: Option<&Value>, min: Option<usize>, max: Option<usize>, issues: &mut ZodIssues) -> Option<String> {
  let trimmed = zod_string(value, issues).map(|text| Value::String(js_trim(text).to_string()));
  let checked = trimmed.as_ref().or(value);
  if let Some(minimum) = min {
    zod_min(checked, minimum, issues);
  }
  if let Some(maximum) = max {
    zod_max(checked, maximum, issues);
  }
  match trimmed {
    Some(Value::String(text)) => Some(text),
    _ => None,
  }
}

fn zod_enum(value: Option<&Value>, options: &[&str], issues: &mut ZodIssues) -> Option<String> {
  match value {
    Some(Value::String(text)) if options.contains(&text.as_str()) => Some(text.clone()),
    _ => {
      let expected = options.iter().map(|option| format!("\"{option}\"")).collect::<Vec<_>>().join("|");
      issues.abort(format!("Invalid option: expected one of {expected}"));
      None
    }
  }
}

/// JavaScript own-key order: array-index keys ascending, then insertion order.
fn js_key_order(object: &Map<String, Value>) -> Vec<(&String, &Value)> {
  let index = |key: &str| {
    (key == "0" || (!key.starts_with('0') && !key.is_empty() && key.bytes().all(|byte| byte.is_ascii_digit())))
      .then(|| key.parse::<u32>().ok().filter(|value| *value < u32::MAX))
      .flatten()
  };
  let mut indexed: Vec<_> = object.iter().filter_map(|(key, value)| index(key).map(|position| (position, key, value))).collect();
  indexed.sort_by_key(|(position, _, _)| *position);
  indexed
    .into_iter()
    .map(|(_, key, value)| (key, value))
    .chain(object.iter().filter(|(key, _)| index(key).is_none()))
    .collect()
}

/// `z.record(z.string(), z.string())`.
fn zod_string_record(value: &Value, issues: &mut ZodIssues) -> Option<Map<String, Value>> {
  let Value::Object(object) = value else {
    issues.abort(format!("Invalid input: expected record, received {}", js_type_name(value)));
    return None;
  };
  let mut output = Map::new();
  let mut valid = true;
  for (key, entry) in js_key_order(object) {
    match entry {
      Value::String(_) if key != "__proto__" => {
        output.insert(key.clone(), entry.clone());
      }
      Value::String(_) => {}
      other => {
        valid = false;
        issues.abort(format!("Invalid input: expected string, received {}", js_type_name(other)));
      }
    }
  }
  valid.then_some(output)
}

/// `z.array(z.string()).max(64)`.
fn zod_args(value: &Value, issues: &mut ZodIssues) -> Option<Vec<Value>> {
  let Value::Array(items) = value else {
    issues.abort(format!("Invalid input: expected array, received {}", js_type_name(value)));
    zod_max(Some(value), 64, issues);
    return None;
  };
  let before = issues.messages.len();
  for item in items {
    zod_string(Some(item), issues);
  }
  zod_max(Some(value), 64, issues);
  (issues.messages.len() == before).then(|| items.clone())
}

/// `mcpReadOnlyToolAllowlistSchema`.
fn zod_allowlist(value: &Value, issues: &mut ZodIssues) -> Option<Vec<String>> {
  let Value::Array(items) = value else {
    issues.abort(format!("Invalid input: expected array, received {}", js_type_name(value)));
    zod_max(Some(value), 100, issues);
    return None;
  };
  let mut scope = ZodIssues::default();
  let mut names = Vec::new();
  for item in items {
    let mut element = ZodIssues::default();
    let name = zod_string(Some(item), &mut element);
    zod_max(Some(item), 256, &mut element);
    if let Some(name) = name.filter(|_| !element.aborted) {
      if js_trim(name).is_empty() {
        element.messages.push("Tool names cannot be empty.".to_string());
      }
      names.push(name.to_string());
    }
    scope.merge(element);
  }
  zod_max(Some(value), 100, &mut scope);
  if !scope.aborted {
    let mut seen = std::collections::HashSet::new();
    if !names.iter().all(|name| seen.insert(name.as_str())) {
      scope.messages.push("Tool names must be unique.".to_string());
    }
  }
  let valid = scope.messages.is_empty();
  issues.merge(scope);
  valid.then_some(names)
}

#[derive(Debug)]
struct UpsertInput {
  cwd: String,
  name: String,
  original_name: Option<String>,
  scope: Option<String>,
  transport: String,
  command: Option<String>,
  args: Option<Vec<Value>>,
  env: Option<Map<String, Value>>,
  url: Option<String>,
  headers: Option<Map<String, Value>>,
  allowlist: Option<Vec<String>>,
  enabled: bool,
}

impl UpsertInput {
  /// The parsed payload in `mcpUpsertSchema` shape order (what `parseIpcInput` returns).
  fn to_value(&self) -> Value {
    let mut output = Map::new();
    output.insert("cwd".into(), Value::String(self.cwd.clone()));
    output.insert("name".into(), Value::String(self.name.clone()));
    let mut optional = |key: &str, value: Option<Value>| {
      if let Some(value) = value {
        output.insert(key.into(), value);
      }
    };
    optional("originalName", self.original_name.clone().map(Value::String));
    optional("scope", self.scope.clone().map(Value::String));
    optional("transport", Some(Value::String(self.transport.clone())));
    optional("command", self.command.clone().map(Value::String));
    optional("args", self.args.clone().map(Value::Array));
    optional("env", self.env.clone().map(Value::Object));
    optional("url", self.url.clone().map(Value::String));
    optional("headers", self.headers.clone().map(Value::Object));
    optional(
      "readOnlyToolAllowlist",
      self.allowlist.as_ref().map(|names| Value::Array(names.iter().cloned().map(Value::String).collect())),
    );
    optional("enabled", Some(Value::Bool(self.enabled)));
    Value::Object(output)
  }
}

fn server_name_is_valid(name: &str) -> bool {
  !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'))
}

/// `parseIpcInput(mcpUpsertSchema, input, "mcp:upsert")`.
fn parse_upsert(context: &Value) -> PluginResult<UpsertInput> {
  let fail = |messages: Vec<String>| PluginError::execution(format!("Invalid IPC payload for {UPSERT_CHANNEL}: {}", messages.join(", ")));
  let object = match context.get("input") {
    Some(Value::Object(object)) => object,
    other => return Err(fail(vec![format!("Invalid input: expected object, received {}", received(other))])),
  };
  let mut issues = ZodIssues::default();
  let cwd = zod_trimmed_string(object.get("cwd"), Some(1), None, &mut issues);
  let name = {
    let mut field = ZodIssues::default();
    let name = zod_trimmed_string(object.get("name"), Some(1), Some(64), &mut field);
    if let Some(name) = name.as_deref().filter(|_| !field.aborted)
      && !server_name_is_valid(name)
    {
      field.messages.push("Server names may use letters, numbers, dot, dash and underscore.".to_string());
    }
    issues.merge(field);
    name
  };
  let original_name = object.get("originalName").map(|value| zod_trimmed_string(Some(value), Some(1), None, &mut issues));
  let scope = object.get("scope").map(|value| zod_enum(Some(value), &["user", "project"], &mut issues));
  let transport = zod_enum(object.get("transport"), &["stdio", "http"], &mut issues);
  let command = object.get("command").map(|value| zod_trimmed_string(Some(value), None, None, &mut issues));
  let args = object.get("args").map(|value| zod_args(value, &mut issues));
  let env = object.get("env").map(|value| zod_string_record(value, &mut issues));
  let url = object.get("url").map(|value| zod_trimmed_string(Some(value), None, None, &mut issues));
  let headers = object.get("headers").map(|value| zod_string_record(value, &mut issues));
  let allowlist = object.get("readOnlyToolAllowlist").map(|value| zod_allowlist(value, &mut issues));
  let enabled = match object.get("enabled") {
    Some(Value::Bool(flag)) => Some(*flag),
    other => {
      issues.abort(format!("Invalid input: expected boolean, received {}", received(other)));
      None
    }
  };
  if !issues.aborted {
    let transport = transport.as_deref();
    let command = command.as_ref().and_then(|command| command.as_deref());
    let url = url.as_ref().and_then(|url| url.as_deref());
    if transport == Some("stdio") && command.is_none_or(|command| js_trim(command).is_empty()) {
      issues.messages.push("Local servers need a command.".to_string());
    }
    if transport == Some("http") && !url.is_some_and(|url| url.starts_with("http://") || url.starts_with("https://")) {
      issues.messages.push("Remote servers need an http(s) URL.".to_string());
    }
  }
  if !issues.messages.is_empty() {
    return Err(fail(issues.messages));
  }
  let required = || PluginError::execution(format!("Invalid IPC payload for {UPSERT_CHANNEL}"));
  Ok(UpsertInput {
    cwd: cwd.ok_or_else(required)?,
    name: name.ok_or_else(required)?,
    original_name: original_name.flatten(),
    scope: scope.flatten(),
    transport: transport.ok_or_else(required)?,
    command: command.flatten(),
    args: args.flatten(),
    env: env.flatten(),
    url: url.flatten(),
    headers: headers.flatten(),
    allowlist: allowlist.flatten(),
    enabled: enabled.ok_or_else(required)?,
  })
}

fn js_value_from_json(value: &Value) -> JsValue {
  match value {
    Value::Null => JsValue::Null,
    Value::Bool(flag) => JsValue::Bool(*flag),
    Value::Number(number) => JsValue::Number(number.as_f64().unwrap_or(f64::NAN)),
    Value::String(text) => JsValue::String(utf16(text)),
    Value::Array(items) => JsValue::Array(items.iter().map(js_value_from_json).collect()),
    Value::Object(object) => {
      let mut output = JsObject::default();
      for (key, entry) in object {
        output.set(utf16(key), js_value_from_json(entry));
      }
      JsValue::Object(output)
    }
  }
}

/// TS `buildRawEntry` (including `validateReadOnlyToolAllowlist`).
fn build_raw_entry(input: &UpsertInput) -> Result<JsValue, String> {
  let allowlist = input.allowlist.clone().unwrap_or_default();
  if allowlist.iter().any(|name| js_trim(name).is_empty() || name.encode_utf16().count() > 256) {
    return Err("readOnlyToolAllowlist names must be non-empty strings of at most 256 characters.".to_string());
  }
  let mut entry = JsObject::default();
  let non_empty = |map: &Option<Map<String, Value>>| map.as_ref().filter(|map| !map.is_empty()).map(|map| js_value_from_json(&Value::Object(map.clone())));
  if input.transport == "http" {
    let url = input.url.as_deref().map(js_trim).filter(|url| !url.is_empty()).ok_or("Remote servers need a URL.")?;
    entry.set(utf16("url"), JsValue::String(utf16(url)));
    if let Some(headers) = non_empty(&input.headers) {
      entry.set(utf16("headers"), headers);
    }
  } else {
    let command = input.command.as_deref().map(js_trim).filter(|command| !command.is_empty()).ok_or("Local servers need a command.")?;
    entry.set(utf16("command"), JsValue::String(utf16(command)));
    if let Some(args) = input.args.as_ref().filter(|args| !args.is_empty()) {
      entry.set(utf16("args"), js_value_from_json(&Value::Array(args.clone())));
    }
    if let Some(env) = non_empty(&input.env) {
      entry.set(utf16("env"), env);
    }
  }
  if !allowlist.is_empty() {
    entry.set(utf16("readOnlyToolAllowlist"), JsValue::Array(allowlist.iter().map(|name| JsValue::String(utf16(name))).collect()));
  }
  if !input.enabled {
    entry.set(utf16("disabled"), JsValue::Bool(true));
  }
  Ok(JsValue::Object(entry))
}

/// TS `upsertMcpServerEntry`; returns the file that was written and the post-write
/// `config_file_states`.
fn upsert_entry(input: &UpsertInput, home: &Path) -> Result<(PathBuf, Value), String> {
  let _guard = lock_mcp_config();
  let cwd = Path::new(&input.cwd);
  let lookup = utf16(input.original_name.as_deref().unwrap_or(&input.name));
  let [user_path, workspace_path] = mcp_config_paths(cwd, home);
  let target = find_entry_source(cwd, &lookup, home)
    .unwrap_or(if input.scope.as_deref() == Some("user") { user_path } else { workspace_path });
  let mut doc = read_js_document(&target)?;
  let name = utf16(&input.name);
  let mut map = editable_server_map(&mut doc);
  if let (Some(map), Some(original)) = (map.as_deref_mut(), input.original_name.as_deref())
    && original != input.name
  {
    map.remove(&utf16(original));
  }
  let raw = build_raw_entry(input)?;
  if let Some(map) = map
    && (name != utf16("__proto__") || map.get(&name).is_some())
  {
    map.set(name, raw);
  }
  write_js_document(&target, &doc)?;
  let files = config_file_states(cwd, home);
  Ok((target, files))
}

fn run_upsert(context: &Value) -> PluginResult<Value> {
  let input = parse_upsert(context)?;
  let (target, files) = upsert_entry(&input, &home_dir()).map_err(PluginError::execution)?;
  super::sidecar_rpc::invoke(
    UPSERT_APPLIED_CHANNEL,
    vec![input.to_value(), Value::String(target.to_string_lossy().into_owned()), files],
  )
}

struct McpUpsertCapability;

impl CapabilityImplementation for McpUpsertCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { super::sidecar_rpc::run_blocking(move || run_upsert(&context)).await })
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
    assert_eq!(McpConfigPlugin::manifest_definition().provides.len(), 6);
    assert_eq!(McpConfigPlugin.providers().len(), 6);
  }
}

#[cfg(test)]
mod write_tests {
  use super::*;
  use serde_json::json;

  fn temp_root(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("modus-mcp-write-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join(".modus")).unwrap();
    root
  }

  fn edit(cwd: &Path, name: &str, enabled: Option<bool>, home: &Path) -> Result<(), String> {
    edit_entry(&EntryEdit { cwd: cwd.to_string_lossy().to_string(), name: name.to_string(), enabled }, home).map(|_| ())
  }

  #[test]
  fn config_file_states_send_raw_files_with_increasing_seq() {
    let root = temp_root("states");
    let home = root.join("home");
    fs::create_dir_all(home.join(".modus")).unwrap();
    let workspace_path = root.join(".modus").join("mcp.json");
    // A torn file is passed through verbatim; the sidecar parses it as it always did.
    fs::write(&workspace_path, "{\"mcpServers\":{").unwrap();

    let first = config_file_states(&root, &home);
    let second = config_file_states(&root, &home);

    assert_eq!(first[0]["exists"], false);
    assert!(first[0].get("text").is_none());
    assert_eq!(first[1]["path"], workspace_path.to_string_lossy().as_ref());
    assert_eq!(first[1]["exists"], true);
    assert_eq!(first[1]["text"], "{\"mcpServers\":{");
    let seq = |states: &Value, index: usize| states[index]["seq"].as_u64().unwrap();
    assert!(seq(&first, 0) < seq(&first, 1) && seq(&first, 1) < seq(&second, 0));

    #[cfg(unix)]
    {
      fs::create_dir_all(home.join(".modus").join("mcp.json")).unwrap();
      let states = config_file_states(&root, &home);
      assert_eq!(states[0]["exists"], true);
      assert!(states[0]["readError"].as_str().unwrap().starts_with("EISDIR"));
    }
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn edits_return_the_post_write_snapshot() {
    let root = temp_root("edit-snapshot");
    let home = root.join("home");
    fs::write(root.join(".modus").join("mcp.json"), r#"{"mcpServers":{"s":{"url":"u"}}}"#).unwrap();
    let files = edit_entry(&EntryEdit { cwd: root.to_string_lossy().to_string(), name: "s".to_string(), enabled: Some(false) }, &home)
      .unwrap();
    assert_eq!(files[1]["text"], fs::read_to_string(root.join(".modus").join("mcp.json")).unwrap());
    assert!(files[1]["text"].as_str().unwrap().contains("\"disabled\": true"));
    let _ = fs::remove_dir_all(root);
  }

  /// Expected outputs captured from `removeMcpServerEntry` / `setMcpServerEnabledEntry` on Node.
  #[test]
  fn rewrites_match_typescript_byte_for_byte() {
    let cases: &[(&str, &str, &str, Option<bool>, &str)] = &[
    (r#"numbers"#, r#"{"mcpServers":{"s":{"command":"x","n":[1.0,1e2,-0,0.1,1e21,1.5e-7,123456789012345678901,1e400,5e-324,0.000001]}}}"#, r#"s"#, Some(false), r#"{
  "mcpServers": {
    "s": {
      "command": "x",
      "n": [
        1,
        100,
        0,
        0.1,
        1e+21,
        1.5e-7,
        123456789012345680000,
        null,
        5e-324,
        0.000001
      ],
      "disabled": true
    }
  }
}
"#),
    (r#"strings"#, r#"{"mcpServers":{"s":{"command":"\ud800 \u00e9 é \u0001 \/ \b\f\n\r\t \" \\ \u2028 \ud83d\ude00"}}}"#, r#"s"#, Some(false), r#"{
  "mcpServers": {
    "s": {
      "command": "\ud800 é é \u0001 / \b\f\n\r\t \" \\   😀",
      "disabled": true
    }
  }
}
"#),
    (r#"dupes"#, r#"{"mcpServers":{"s":{"command":"a","x":1,"command":"b"}},"mcpServers":{"s":{"command":"c","enabled":true}}}"#, r#"s"#, Some(false), r#"{
  "mcpServers": {
    "s": {
      "command": "c",
      "disabled": true
    }
  }
}
"#),
    (r#"nested"#, r#"{"mcp":{"servers":{"s":{"command":"c","disabled":true}}},"servers":{"s":{"command":"w"}}}"#, r#"s"#, Some(true), r#"{
  "mcp": {
    "servers": {
      "s": {
        "command": "c"
      }
    }
  },
  "servers": {
    "s": {
      "command": "w"
    }
  }
}
"#),
    (r#"rootmap"#, r#"{"s":{"url":"u"},"other":5}"#, r#"s"#, None, r#"{
  "other": 5
}
"#),
    (r#"entry-array"#, r#"{"mcpServers":{"s":[1,{"a":[]}]}}"#, r#"s"#, Some(false), r#"{
  "mcpServers": {
    "s": [
      1,
      {
        "a": []
      }
    ]
  }
}
"#),
    (r#"empty"#, r#"{"mcpServers":{"s":{"command":"c","args":[],"env":{}}}}"#, r#"s"#, Some(false), r#"{
  "mcpServers": {
    "s": {
      "command": "c",
      "args": [],
      "env": {},
      "disabled": true
    }
  }
}
"#),
    (r#"proto-nomap"#, r#"{"a":1}"#, r#"__proto__"#, None, r#"{
  "a": 1,
  "mcpServers": {}
}
"#),
    (r#"proto-array"#, r#"[1,2]"#, r#"__proto__"#, Some(false), r#"[
  1,
  2
]
"#),
    (r#"proto-prim"#, r#"5"#, r#"__proto__"#, Some(true), r#"{
  "mcpServers": {}
}
"#),
    (r#"proto-own"#, r#"{"mcpServers":{"__proto__":{"command":"c"},"k":{"url":"u"}}}"#, r#"__proto__"#, Some(false), r#"{
  "mcpServers": {
    "__proto__": {
      "command": "c",
      "disabled": true
    },
    "k": {
      "url": "u"
    }
  }
}
"#),
    (r#"order"#, r#"{"z":1,"mcpServers":{"b":{"url":"u"},"2":{"command":"c"},"a":{"command":"c"},"1":{"command":"c","enabled":false,"disabled":false}},"10":true,"01":2}"#, r#"1"#, Some(true), r#"{
  "10": true,
  "z": 1,
  "mcpServers": {
    "1": {
      "command": "c"
    },
    "2": {
      "command": "c"
    },
    "b": {
      "url": "u"
    },
    "a": {
      "command": "c"
    }
  },
  "01": 2
}
"#),
    ];
    for (label, input, name, enabled, expected) in cases {
      let cwd = temp_root(label);
      let home = temp_root(&format!("{label}-home"));
      let path = cwd.join(".modus").join("mcp.json");
      fs::write(&path, input).unwrap();
      edit(&cwd, name, *enabled, &home).unwrap();
      assert_eq!(fs::read_to_string(&path).unwrap(), *expected, "{label}");
      let _ = fs::remove_dir_all(cwd);
      let _ = fs::remove_dir_all(home);
    }
  }

  #[test]
  fn invalid_workspace_file_falls_back_to_user_and_missing_entries_error() {
    let cwd = temp_root("fallback");
    let home = temp_root("fallback-home");
    fs::write(cwd.join(".modus").join("mcp.json"), "not json").unwrap();
    fs::write(home.join(".modus").join("mcp.json"), r#"{"mcpServers":{"s":{"url":"u"}}}"#).unwrap();
    edit(&cwd, "s", Some(false), &home).unwrap();
    assert_eq!(fs::read_to_string(home.join(".modus").join("mcp.json")).unwrap(), r#"{
  "mcpServers": {
    "s": {
      "url": "u",
      "disabled": true
    }
  }
}
"#);
    assert_eq!(fs::read_to_string(cwd.join(".modus").join("mcp.json")).unwrap(), "not json");
    assert_eq!(edit(&cwd, "nope", None, &home).unwrap_err(), r#"No editable entry found for "nope"."#);
    let _ = fs::remove_dir_all(cwd);
    let _ = fs::remove_dir_all(home);
  }

  fn parse_error(input: Option<Value>, with_enabled: bool) -> String {
    let context = input.map_or_else(|| json!({}), |input| json!({ "input": input }));
    let channel = if with_enabled { SET_ENABLED_CHANNEL } else { DELETE_CHANNEL };
    match parse_entry_edit(&context, channel, with_enabled) {
      Ok(_) => "ok".to_string(),
      Err(error) => error.to_string(),
    }
  }

  /// Messages captured from `parseIpcInput(mcpServerNameSchema | mcpSetEnabledSchema, ...)`.
  #[test]
  fn validation_messages_match_zod() {
    let cases: Vec<(Option<Value>, &str, &str)> = vec![
      (None, "Invalid input: expected object, received undefined", "Invalid input: expected object, received undefined"),
      (Some(json!(null)), "Invalid input: expected object, received null", "Invalid input: expected object, received null"),
      (Some(json!([])), "Invalid input: expected object, received array", "Invalid input: expected object, received array"),
      (Some(json!(5)), "Invalid input: expected object, received number", "Invalid input: expected object, received number"),
      (Some(json!({})), "Invalid input: expected string, received undefined, Invalid input: expected string, received undefined", "Invalid input: expected string, received undefined, Invalid input: expected string, received undefined, Invalid input: expected boolean, received undefined"),
      (Some(json!({ "cwd": "", "name": "  " })), "Too small: expected string to have >=1 characters, Too small: expected string to have >=1 characters", "Too small: expected string to have >=1 characters, Too small: expected string to have >=1 characters, Invalid input: expected boolean, received undefined"),
      (Some(json!({ "cwd": [], "name": {} })), "Invalid input: expected string, received array, Too small: expected array to have >=1 items, Invalid input: expected string, received object", "Invalid input: expected string, received array, Too small: expected array to have >=1 items, Invalid input: expected string, received object, Invalid input: expected boolean, received undefined"),
      (Some(json!({ "cwd": { "length": 0 }, "name": { "length": "3" } })), "Invalid input: expected string, received object, Too small: expected unknown to be >=1, Invalid input: expected string, received object", "Invalid input: expected string, received object, Too small: expected unknown to be >=1, Invalid input: expected string, received object, Invalid input: expected boolean, received undefined"),
      (Some(json!({ "cwd": { "length": null }, "name": [1] })), "Invalid input: expected string, received object, Too small: expected unknown to be >=1, Invalid input: expected string, received array", "Invalid input: expected string, received object, Too small: expected unknown to be >=1, Invalid input: expected string, received array, Invalid input: expected boolean, received undefined"),
      (Some(json!({ "cwd": 1, "name": true, "enabled": "x" })), "Invalid input: expected string, received number, Invalid input: expected string, received boolean", "Invalid input: expected string, received number, Invalid input: expected string, received boolean, Invalid input: expected boolean, received string"),
      (Some(json!({ "cwd": "a", "name": "b", "enabled": null })), "ok", "Invalid input: expected boolean, received null"),
    ];
    for (input, delete_message, set_enabled_message) in cases {
      let prefixed = |channel: &str, message: &str| if message == "ok" { message.to_string() } else { format!("Invalid IPC payload for {channel}: {message}") };
      assert_eq!(parse_error(input.clone(), false), prefixed(DELETE_CHANNEL, delete_message));
      assert_eq!(parse_error(input, true), prefixed(SET_ENABLED_CHANNEL, set_enabled_message));
    }
    let parsed = parse_entry_edit(&json!({ "input": { "cwd": " /a ", "name": "\u{FEFF}x\u{3000}", "enabled": true, "extra": 1 } }), SET_ENABLED_CHANNEL, true).unwrap();
    assert_eq!((parsed.cwd.as_str(), parsed.name.as_str(), parsed.enabled), ("/a", "x", Some(true)));
    let untrimmed = parse_entry_edit(&json!({ "input": { "cwd": "\u{85}", "name": "n" } }), DELETE_CHANNEL, false).unwrap();
    assert_eq!(untrimmed.cwd, "\u{85}");
  }

  #[test]
  fn js_number_formatting() {
    for (number, expected) in [(1.0, "1"), (-0.0, "0"), (0.1, "0.1"), (1e21, "1e+21"), (1e20, "100000000000000000000"), (1.5e-7, "1.5e-7"), (0.000001, "0.000001"), (5e-324, "5e-324"), (-2.5e-10, "-2.5e-10"), (123.456, "123.456")] {
      assert_eq!(js_json::number_to_string(number), expected);
    }
  }

  #[test]
  fn normalizes_relative_parent_segments_like_node_path_join() {
    assert_eq!(normalize_path(Path::new("../../a/./b/../c")), PathBuf::from("../../a/c"));
    assert_eq!(normalize_path(Path::new("/../a")), PathBuf::from("/a"));
  }
}

#[cfg(test)]
mod upsert_tests {
  use super::*;
  use serde_json::json;

  fn temp_dir(label: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("modus-mcp-upsert-{label}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&path);
    fs::create_dir_all(&path).unwrap();
    path
  }

  /// Captured from Node 24 `JSON.parse`.
  #[test]
  fn json_parse_errors_match_v8() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("fixtures/v8_json_parse_errors.json")).unwrap();
    for case in cases {
      let input = case["input"].as_str().unwrap();
      let actual = js_json::parse(input).err();
      assert_eq!(actual.as_deref(), case["error"].as_str(), "{input:?}");
    }
  }

  /// Captured from `parseIpcInput(mcpUpsertSchema, input, "mcp:upsert")` (Zod 4.6).
  #[test]
  fn upsert_validation_matches_zod() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("fixtures/mcp_upsert_zod.json")).unwrap();
    for case in cases {
      let context = json!({ "input": case["input"] });
      match (parse_upsert(&context), case.get("ok").and_then(Value::as_str)) {
        (Ok(parsed), Some(expected)) => assert_eq!(parsed.to_value().to_string(), expected, "{}", case["input"]),
        (Err(error), None) => assert_eq!(error.to_string(), case["error"].as_str().unwrap(), "{}", case["input"]),
        (Ok(parsed), None) => panic!("{} parsed as {parsed:?}, expected {}", case["input"], case["error"]),
        (Err(error), Some(_)) => panic!("{} failed: {error}", case["input"]),
      }
    }
    let missing = parse_upsert(&json!({})).unwrap_err();
    assert_eq!(missing.to_string(), "Invalid IPC payload for mcp:upsert: Invalid input: expected object, received undefined");
  }

  /// Captured from `upsertMcpServerEntry` on Node.
  #[test]
  fn upsert_rewrites_match_typescript() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("fixtures/mcp_upsert_entries.json")).unwrap();
    for case in cases {
      let label = case["label"].as_str().unwrap();
      let cwd = temp_dir(&format!("{label}-cwd"));
      let home = temp_dir(&format!("{label}-home"));
      let workspace_path = cwd.join(".modus").join("mcp.json");
      let user_path = home.join(".modus").join("mcp.json");
      for (path, text) in [(&workspace_path, &case["workspace"]), (&user_path, &case["user"])] {
        if let Some(text) = text.as_str() {
          fs::create_dir_all(path.parent().unwrap()).unwrap();
          fs::write(path, text).unwrap();
        }
      }
      let mut input = case["input"].clone();
      input["cwd"] = Value::String(cwd.to_string_lossy().into_owned());
      let parsed = parse_upsert(&json!({ "input": input })).unwrap();
      match upsert_entry(&parsed, &home) {
        Ok((target, _)) => {
          let expected = if case["target"] == "user" { &user_path } else { &workspace_path };
          assert_eq!(&target, expected, "{label}");
        }
        Err(error) => {
          let error = error.replace(&*cwd.to_string_lossy(), "<cwd>").replace(&*home.to_string_lossy(), "<home>");
          assert_eq!(Some(error.as_str()), case["error"].as_str(), "{label}");
        }
      }
      for (path, expected) in [(&workspace_path, &case["workspaceAfter"]), (&user_path, &case["userAfter"])] {
        assert_eq!(fs::read_to_string(path).ok().as_deref(), expected.as_str(), "{label} {}", path.display());
      }
      let _ = fs::remove_dir_all(cwd);
      let _ = fs::remove_dir_all(home);
    }
  }

  #[test]
  fn writes_in_place_like_write_file_sync() {
    let root = temp_dir("in-place");
    let real = root.join("real.json");
    fs::write(&real, "{}").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::{MetadataExt, PermissionsExt};
      fs::set_permissions(&real, fs::Permissions::from_mode(0o640)).unwrap();
      let inode = fs::metadata(&real).unwrap().ino();
      let link = root.join("link.json");
      let hard = root.join("hard.json");
      std::os::unix::fs::symlink(&real, &link).unwrap();
      fs::hard_link(&real, &hard).unwrap();
      write_js_document(&link, &JsValue::Null).unwrap();
      assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
      assert_eq!(fs::read_to_string(&hard).unwrap(), "null\n");
      assert_eq!(fs::metadata(&real).unwrap().ino(), inode);
      assert_eq!(fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o640);
      fs::set_permissions(&real, fs::Permissions::from_mode(0o440)).unwrap();
      if let Err(error) = write_js_document(&real, &JsValue::Bool(true)) {
        assert_eq!(error, format!("EACCES: permission denied, open '{}'", real.display()));
      }
      fs::set_permissions(&real, fs::Permissions::from_mode(0o640)).unwrap();
    }
    let _ = fs::remove_dir_all(root);
  }
}
