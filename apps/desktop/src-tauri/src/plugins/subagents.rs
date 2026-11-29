use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use crate::plugins::markdown_config::{
  boolean_value, first_non_heading_line, fold_plain_scalar, normalize_skill_name, parse_frontmatter,
  scalar, FrontmatterValue,
};

pub const SUBAGENTS_PLUGIN_ID: &str = "@modus/subagents";
pub const CAPABILITY_LIST: &str = "subagents.list";
pub const CAPABILITY_GET: &str = "subagents.get";
pub const CAPABILITY_CREATE: &str = "subagents.create";
pub const CAPABILITY_UPDATE: &str = "subagents.update";
pub const CAPABILITY_DELETE: &str = "subagents.delete";

const CAPABILITIES: [&str; 5] = [
  CAPABILITY_LIST,
  CAPABILITY_GET,
  CAPABILITY_CREATE,
  CAPABILITY_UPDATE,
  CAPABILITY_DELETE,
];
const AGENT_FAMILIES: [&str; 4] = [".codex", ".claude", ".cursor", ".modus"];
const MAX_NAME_UTF16: usize = 64;
const MAX_DESCRIPTION_UTF16: usize = 280;
const MAX_MODEL_UTF16: usize = 120;
const MAX_TOOL_UTF16: usize = 80;
const MAX_BODY_UTF16: usize = 20_000;

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn execution(message: impl Into<String>) -> PluginError {
  PluginError::execution(message.into())
}

fn utf16_len(value: &str) -> usize {
  value.encode_utf16().count()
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

fn resolve_path(path: &Path) -> PathBuf {
  let absolute = if path.is_absolute() {
    path.to_path_buf()
  } else {
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join(path)
  };
  normalize_path(&absolute)
}

fn path_inside(root: &Path, path: &Path) -> bool {
  let root = resolve_path(root);
  let path = resolve_path(path);
  path == root || path.starts_with(root)
}

fn home_dir() -> PathBuf {
  dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

#[derive(Clone)]
struct AgentRoot {
  dir: PathBuf,
  source: &'static str,
  scope: &'static str,
}

fn subagent_roots(cwd: &Path, home: &Path) -> Vec<AgentRoot> {
  let mut roots = Vec::new();
  for family in AGENT_FAMILIES {
    roots.push(AgentRoot {
      dir: home.join(family).join("agents"),
      source: family,
      scope: "user",
    });
  }
  for family in AGENT_FAMILIES {
    roots.push(AgentRoot {
      dir: cwd.join(family).join("agents"),
      source: family,
      scope: "workspace",
    });
  }
  roots
}

fn trimmed_string_array(value: Option<&FrontmatterValue>) -> Option<Vec<String>> {
  match value {
    Some(FrontmatterValue::List(items)) => {
      let items = items
        .iter()
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
        .collect::<Vec<_>>();
      (!items.is_empty()).then_some(items)
    }
    Some(FrontmatterValue::Scalar(value)) if !value.trim().is_empty() => {
      let items = value
        .split(',')
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
        .collect::<Vec<_>>();
      (!items.is_empty()).then_some(items)
    }
    _ => None,
  }
}

#[derive(Clone)]
struct Subagent {
  name: String,
  description: String,
  scope: &'static str,
  source: String,
  path: String,
  model: String,
  read_only: bool,
  tools: Option<Vec<String>>,
  disallowed_tools: Option<Vec<String>>,
  isolation: &'static str,
  editable: bool,
  deletable: bool,
  body: String,
}

fn parse_subagent(text: &str, fallback_name: &str) -> Option<Subagent> {
  let (data, body) = parse_frontmatter(text);
  let frontmatter_name = scalar(&data, "name").map(str::trim).filter(|value| !value.is_empty());
  let name = normalize_skill_name(frontmatter_name.unwrap_or(fallback_name));
  if name.is_empty() {
    return None;
  }
  let frontmatter_description = scalar(&data, "description")
    .map(|value| fold_plain_scalar(&value.split('\n').map(str::to_string).collect::<Vec<_>>()))
    .filter(|value| !value.is_empty());
  let description = frontmatter_description
    .or_else(|| first_non_heading_line(&body))
    .unwrap_or_default();
  let tools = trimmed_string_array(data.get("tools"));
  let disallowed_tools = trimmed_string_array(
    data.get("disallowedtools").or_else(|| data.get("disallowed-tools")),
  );
  let isolation = if scalar(&data, "isolation").map(str::trim) == Some("worktree") {
    "worktree"
  } else {
    "shared"
  };
  Some(Subagent {
    name,
    description,
    scope: "",
    source: String::new(),
    path: String::new(),
    model: scalar(&data, "model").filter(|value| !value.is_empty()).unwrap_or("inherit").to_string(),
    read_only: boolean_value(&data, "readonly", false),
    tools,
    disallowed_tools,
    isolation,
    editable: true,
    deletable: false,
    body,
  })
}

fn load_subagent_file(path: &Path, fallback_name: &str, root: &AgentRoot) -> Option<Subagent> {
  let bytes = fs::read(path).ok()?;
  let text = String::from_utf8_lossy(&bytes);
  let mut subagent = parse_subagent(&text, fallback_name)?;
  subagent.scope = root.scope;
  subagent.source = root.source.to_string();
  subagent.path = path.to_string_lossy().to_string();
  subagent.deletable = root.source == ".modus";
  Some(subagent)
}

fn subagent_files_in(root: &AgentRoot) -> Vec<(PathBuf, String)> {
  if !root.dir.exists() {
    return Vec::new();
  }
  let Ok(entries) = fs::read_dir(&root.dir) else {
    return Vec::new();
  };
  let mut entries = entries.flatten().collect::<Vec<_>>();
  entries.sort_by_key(|entry| entry.file_name());
  let mut files = Vec::new();
  for entry in entries {
    let path = entry.path();
    let name = entry.file_name().to_string_lossy().to_string();
    let Ok(metadata) = fs::metadata(&path) else {
      continue;
    };
    if metadata.is_file() && name.to_lowercase().ends_with(".md") {
      let fallback = name.strip_suffix(".md").unwrap_or(&name).to_string();
      files.push((path, fallback));
    }
  }
  files
}

fn load_subagents_for_settings(cwd: &Path, home: &Path) -> Vec<Subagent> {
  let mut subagents = Vec::new();
  for root in subagent_roots(cwd, home) {
    for (path, fallback) in subagent_files_in(&root) {
      if let Some(subagent) = load_subagent_file(&path, &fallback, &root) {
        subagents.push(subagent);
      }
    }
  }
  subagents.sort_by(|a, b| a.name.cmp(&b.name));
  subagents
}

struct BuiltinSubagent {
  name: &'static str,
  description: &'static str,
  tools: &'static [&'static str],
  disallowed_tools: &'static [&'static str],
}

const READ_TOOLS: &[&str] = &["read", "grep", "find", "ls", "fast_codebase"];
const WRITE_SHELL: &[&str] = &["write", "edit", "shell", "process"];
const WRITE_SHELL_MCP: &[&str] = &["write", "edit", "shell", "process", "mcp"];
const TERMINAL_MCP: &[&str] = &[
  "write",
  "edit",
  "shell",
  "process",
  "terminal_run",
  "terminal_read",
  "terminal_list",
  "terminal_write",
  "terminal_kill",
  "mcp",
];
const LIBRARIAN_TOOLS: &[&str] = &[
  "read",
  "grep",
  "find",
  "ls",
  "fast_codebase",
  "web_search",
  "web_fetch",
  "mcp:read-only-allowlist",
];

const BUILTINS: &[BuiltinSubagent] = &[
  BuiltinSubagent {
    name: "explore",
    description: "Explore the codebase and report relevant files and findings.",
    tools: READ_TOOLS,
    disallowed_tools: WRITE_SHELL,
  },
  BuiltinSubagent {
    name: "librarian",
    description: "Research documentation and configured read-only external sources.",
    tools: LIBRARIAN_TOOLS,
    disallowed_tools: WRITE_SHELL_MCP,
  },
  BuiltinSubagent {
    name: "oracle",
    description: "Provide an independent, bounded read-only analysis of a proposal.",
    tools: READ_TOOLS,
    disallowed_tools: WRITE_SHELL_MCP,
  },
  BuiltinSubagent {
    name: "reviewer",
    description: "Review changes for correctness, regressions, and security issues.",
    tools: READ_TOOLS,
    disallowed_tools: WRITE_SHELL_MCP,
  },
  BuiltinSubagent {
    name: "debugger",
    description: "Diagnose failures through read-only inspection without running commands or changing files.",
    tools: READ_TOOLS,
    disallowed_tools: TERMINAL_MCP,
  },
  BuiltinSubagent {
    name: "ui-ux",
    description: "Review renderer design and usability through read-only inspection.",
    tools: READ_TOOLS,
    disallowed_tools: TERMINAL_MCP,
  },
];

fn insert_optional_arrays(subagent: &Subagent, object: &mut serde_json::Map<String, Value>) {
  if let Some(tools) = &subagent.tools {
    object.insert(
      "tools".to_string(),
      Value::Array(tools.iter().cloned().map(Value::String).collect()),
    );
  }
  if let Some(disallowed) = &subagent.disallowed_tools {
    object.insert(
      "disallowedTools".to_string(),
      Value::Array(disallowed.iter().cloned().map(Value::String).collect()),
    );
  }
}

fn subagent_value(subagent: &Subagent, include_body: bool) -> Value {
  let mut object = serde_json::Map::new();
  object.insert("name".to_string(), Value::String(subagent.name.clone()));
  object.insert("description".to_string(), Value::String(subagent.description.clone()));
  object.insert("scope".to_string(), Value::String(subagent.scope.to_string()));
  object.insert("source".to_string(), Value::String(subagent.source.clone()));
  object.insert("path".to_string(), Value::String(subagent.path.clone()));
  object.insert("model".to_string(), Value::String(subagent.model.clone()));
  object.insert("readOnly".to_string(), Value::Bool(subagent.read_only));
  insert_optional_arrays(subagent, &mut object);
  object.insert("isolation".to_string(), Value::String(subagent.isolation.to_string()));
  object.insert("editable".to_string(), Value::Bool(subagent.editable));
  object.insert("deletable".to_string(), Value::Bool(subagent.deletable));
  if include_body {
    object.insert("body".to_string(), Value::String(subagent.body.clone()));
  }
  Value::Object(object)
}

fn builtin_value(builtin: &BuiltinSubagent) -> Value {
  serde_json::json!({
    "name": builtin.name,
    "description": builtin.description,
    "scope": "builtin",
    "source": "builtin",
    "path": format!("builtin:{}", builtin.name),
    "model": "inherit",
    "readOnly": true,
    "tools": builtin.tools,
    "disallowedTools": builtin.disallowed_tools,
    "isolation": "shared",
    "editable": false,
    "deletable": false,
  })
}

fn list_subagents_with_home(cwd: &Path, home: &Path) -> Value {
  let markdown = load_subagents_for_settings(cwd, home);
  let overridden = markdown.iter().map(|agent| agent.name.as_str()).collect::<std::collections::HashSet<_>>();
  let mut output = Vec::new();
  for builtin in BUILTINS {
    if !overridden.contains(builtin.name) {
      output.push(builtin_value(builtin));
    }
  }
  output.extend(markdown.iter().map(|agent| subagent_value(agent, false)));
  Value::Array(output)
}

fn list_subagents(input: &Value) -> PluginResult<Value> {
  let Some(cwd) = input.as_str().map(str::trim).filter(|cwd| !cwd.is_empty()) else {
    return Err(invalid("subagents:list"));
  };
  Ok(list_subagents_with_home(Path::new(cwd), &home_dir()))
}

fn get_subagent_with_home(cwd: &Path, input_path: &str, home: &Path) -> Option<Subagent> {
  let full_path = resolve_path(Path::new(input_path));
  let roots = subagent_roots(cwd, home);
  if !roots.iter().any(|root| path_inside(&root.dir, &full_path)) {
    return None;
  }
  let bytes = fs::read(&full_path).ok()?;
  let root = roots.iter().find(|root| path_inside(&root.dir, &full_path))?;
  let text = String::from_utf8_lossy(&bytes);
  let fallback = full_path
    .file_name()
    .and_then(|name| name.to_str())
    .and_then(|name| name.strip_suffix(".md"))
    .unwrap_or("");
  let mut subagent = parse_subagent(&text, fallback)?;
  subagent.scope = root.scope;
  subagent.source = root.source.to_string();
  subagent.path = full_path.to_string_lossy().to_string();
  subagent.deletable = root.source == ".modus";
  Some(subagent)
}

fn required_string<'a>(object: &'a serde_json::Map<String, Value>, key: &str, channel: &str) -> PluginResult<&'a str> {
  object
    .get(key)
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid(channel))
}

fn object_input<'a>(input: &'a Value, channel: &str) -> PluginResult<&'a serde_json::Map<String, Value>> {
  input.as_object().ok_or_else(|| invalid(channel))
}

fn get_subagent(input: &Value) -> PluginResult<Value> {
  let object = object_input(input, "subagents:get")?;
  let cwd = required_string(object, "cwd", "subagents:get")?;
  let path = required_string(object, "path", "subagents:get")?;
  let subagent = get_subagent_with_home(Path::new(cwd), path, &home_dir());
  Ok(subagent.as_ref().map_or(Value::Null, |agent| subagent_value(agent, true)))
}

fn frontmatter_scalar(value: &str) -> String {
  value.replace("\r\n", " ").replace('\n', " ").trim().to_string()
}

fn subagents_dir(cwd: &Path, scope: &str, home: &Path) -> PathBuf {
  if scope == "user" {
    home.join(".modus").join("agents")
  } else {
    cwd.join(".modus").join("agents")
  }
}

struct SubagentInput<'a> {
  cwd: &'a str,
  scope: &'a str,
  name: &'a str,
  description: &'a str,
  model: Option<&'a str>,
  read_only: bool,
  tools: Option<Vec<String>>,
  disallowed_tools: Option<Vec<String>>,
  isolation: &'a str,
  body: &'a str,
}

fn string_list(object: &serde_json::Map<String, Value>, key: &str, channel: &str) -> PluginResult<Option<Vec<String>>> {
  let Some(value) = object.get(key) else {
    return Ok(None);
  };
  let Some(items) = value.as_array() else {
    return Err(invalid(channel));
  };
  let mut output = Vec::new();
  for item in items {
    let Some(raw) = item.as_str() else {
      return Err(invalid(channel));
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || utf16_len(trimmed) > MAX_TOOL_UTF16 {
      return Err(invalid(channel));
    }
    output.push(trimmed.to_string());
  }
  Ok(Some(output))
}

fn parse_subagent_input<'a>(
  input: &'a Value,
  channel: &str,
) -> PluginResult<SubagentInput<'a>> {
  let object = object_input(input, channel)?;
  let cwd = required_string(object, "cwd", channel)?;
  let scope = match object.get("scope") {
    None => "workspace",
    Some(value) => {
      let Some(scope) = value.as_str() else {
        return Err(invalid(channel));
      };
      if scope != "user" && scope != "workspace" {
        return Err(invalid(channel));
      }
      scope
    }
  };
  let name = required_string(object, "name", channel)?;
  if utf16_len(name) > MAX_NAME_UTF16 {
    return Err(invalid(channel));
  }
  let Some(description_raw) = object.get("description").and_then(Value::as_str) else {
    return Err(invalid(channel));
  };
  let description = description_raw.trim();
  if utf16_len(description) > MAX_DESCRIPTION_UTF16 {
    return Err(invalid(channel));
  }
  let model = match object.get("model") {
    None => None,
    Some(value) => {
      let Some(model) = value.as_str() else {
        return Err(invalid(channel));
      };
      if utf16_len(model) > MAX_MODEL_UTF16 {
        return Err(invalid(channel));
      }
      Some(model)
    }
  };
  let Some(read_only) = object.get("readOnly").and_then(Value::as_bool) else {
    return Err(invalid(channel));
  };
  let tools = string_list(object, "tools", channel)?;
  let disallowed_tools = string_list(object, "disallowedTools", channel)?;
  let isolation = match object.get("isolation") {
    None => "shared",
    Some(value) => {
      let Some(isolation) = value.as_str() else {
        return Err(invalid(channel));
      };
      if isolation != "shared" && isolation != "worktree" {
        return Err(invalid(channel));
      }
      isolation
    }
  };
  let Some(body_raw) = object.get("body").and_then(Value::as_str) else {
    return Err(invalid(channel));
  };
  let body = body_raw.trim();
  if body.is_empty() || utf16_len(body) > MAX_BODY_UTF16 {
    return Err(invalid(channel));
  }
  Ok(SubagentInput {
    cwd,
    scope,
    name,
    description,
    model,
    read_only,
    tools,
    disallowed_tools,
    isolation,
    body,
  })
}

fn render_subagent_file(input: &SubagentInput<'_>) -> String {
  let name = normalize_skill_name(input.name);
  let model = input.model.filter(|model| !model.is_empty()).unwrap_or("inherit");
  let mut lines = vec![
    "---".to_string(),
    format!("name: {name}"),
    format!("description: {}", frontmatter_scalar(input.description)),
    format!("model: {}", frontmatter_scalar(model)),
    format!("readonly: {}", if input.read_only { "true" } else { "false" }),
  ];
  if input.tools.as_ref().is_some_and(|tools| !tools.is_empty()) {
    let tools = input.tools.as_ref().unwrap();
    lines.push(format!(
      "tools: [{}]",
      tools.iter().map(|item| frontmatter_scalar(item)).collect::<Vec<_>>().join(", ")
    ));
  }
  if input.disallowed_tools.as_ref().is_some_and(|tools| !tools.is_empty()) {
    let tools = input.disallowed_tools.as_ref().unwrap();
    lines.push(format!(
      "disallowedTools: [{}]",
      tools.iter().map(|item| frontmatter_scalar(item)).collect::<Vec<_>>().join(", ")
    ));
  }
  if input.isolation == "worktree" {
    lines.push("isolation: worktree".to_string());
  }
  lines.push("---".to_string());
  lines.push(String::new());
  lines.push(input.body.trim().to_string());
  lines.push(String::new());
  lines.join("\n")
}

fn create_subagent_with_home(input: &Value, home: &Path) -> PluginResult<Value> {
  let parsed = parse_subagent_input(input, "subagents:create")?;
  let name = normalize_skill_name(parsed.name);
  if name.is_empty() {
    return Err(execution("Subagent name must contain at least one letter or number."));
  }
  let dir = subagents_dir(Path::new(parsed.cwd), parsed.scope, home);
  let path = dir.join(format!("{name}.md"));
  if path.exists() {
    return Err(execution(format!("A subagent named \"{name}\" already exists in this location.")));
  }
  fs::create_dir_all(&dir).map_err(|error| execution(format!("could not create subagent directory: {error}")))?;
  fs::write(&path, render_subagent_file(&parsed))
    .map_err(|error| execution(format!("could not create subagent: {error}")))?;
  let created = get_subagent_with_home(Path::new(parsed.cwd), &path.to_string_lossy(), home)
    .ok_or_else(|| execution("Failed to create subagent."))?;
  Ok(subagent_value(&created, false))
}

fn update_subagent_with_home(input: &Value, home: &Path) -> PluginResult<Value> {
  let parsed = parse_subagent_input(input, "subagents:update")?;
  let object = object_input(input, "subagents:update")?;
  let path = required_string(object, "path", "subagents:update")?;
  let existing = get_subagent_with_home(Path::new(parsed.cwd), path, home)
    .ok_or_else(|| execution("Subagent file is not in a known agents directory."))?;
  fs::write(&existing.path, render_subagent_file(&parsed))
    .map_err(|error| execution(format!("could not update subagent: {error}")))?;
  let updated = get_subagent_with_home(Path::new(parsed.cwd), &existing.path, home)
    .ok_or_else(|| execution("Failed to update subagent."))?;
  Ok(subagent_value(&updated, false))
}

fn delete_subagent_with_home(input: &Value, home: &Path) -> PluginResult<Value> {
  let object = object_input(input, "subagents:delete")?;
  let cwd = required_string(object, "cwd", "subagents:delete")?;
  let path = required_string(object, "path", "subagents:delete")?;
  let existing = get_subagent_with_home(Path::new(cwd), path, home)
    .ok_or_else(|| execution("Subagent file is not in a known agents directory."))?;
  if !existing.deletable {
    return Err(execution("Only Modus-managed subagents can be deleted from Settings."));
  }
  fs::remove_file(&existing.path).map_err(|error| execution(format!("could not delete subagent: {error}")))?;
  Ok(list_subagents_with_home(Path::new(cwd), home))
}

fn create_subagent(input: &Value) -> PluginResult<Value> {
  create_subagent_with_home(input, &home_dir())
}

fn update_subagent(input: &Value) -> PluginResult<Value> {
  update_subagent_with_home(input, &home_dir())
}

fn delete_subagent(input: &Value) -> PluginResult<Value> {
  delete_subagent_with_home(input, &home_dir())
}

#[derive(Clone, Copy)]
enum SubagentsCapabilityKind {
  List,
  Get,
  Create,
  Update,
  Delete,
}

struct SubagentsCapability {
  kind: SubagentsCapabilityKind,
}

impl CapabilityImplementation for SubagentsCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        SubagentsCapabilityKind::List => list_subagents(&context),
        SubagentsCapabilityKind::Get => get_subagent(&context),
        SubagentsCapabilityKind::Create => create_subagent(&context),
        SubagentsCapabilityKind::Update => update_subagent(&context),
        SubagentsCapabilityKind::Delete => delete_subagent(&context),
      }
    })
  }
}

pub struct SubagentsPlugin;

impl SubagentsPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: SUBAGENTS_PLUGIN_ID.to_string(),
      name: "Modus Subagents".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Settings-facing Markdown subagent discovery and management".to_string(),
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

impl ModusPlugin for SubagentsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| {
        let kind = match *capability {
          CAPABILITY_LIST => SubagentsCapabilityKind::List,
          CAPABILITY_GET => SubagentsCapabilityKind::Get,
          CAPABILITY_CREATE => SubagentsCapabilityKind::Create,
          CAPABILITY_UPDATE => SubagentsCapabilityKind::Update,
          CAPABILITY_DELETE => SubagentsCapabilityKind::Delete,
          _ => unreachable!("unmapped subagents capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(SubagentsCapability { kind }),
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
      "modus-subagents-test-{name}-{}",
      std::process::id()
    ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root
  }

  fn write_agent(root: &Path, name: &str, description: &str) -> PathBuf {
    let dir = root.join("agents");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{name}.md"));
    fs::write(
      &path,
      format!("---\nname: {name}\ndescription: {description}\n---\n{description}"),
    )
    .unwrap();
    path
  }

  #[test]
  fn parses_frontmatter_defaults_tools_and_isolation() {
    let agent = parse_subagent(
      "---\nname: Security Auditor\ndescription: Review auth\nreadonly: true\n---\nBody",
      "fallback",
    )
    .unwrap();
    assert_eq!(agent.name, "security-auditor");
    assert_eq!(agent.description, "Review auth");
    assert_eq!(agent.model, "inherit");
    assert!(agent.read_only);
    assert_eq!(agent.isolation, "shared");

    let agent = parse_subagent(
      "---\ntools: [read, grep]\ndisallowedTools:\n  - shell\nisolation: worktree\n---\nBody",
      "researcher",
    )
    .unwrap();
    assert_eq!(agent.tools, Some(vec!["read".to_string(), "grep".to_string()]));
    assert_eq!(agent.disallowed_tools, Some(vec!["shell".to_string()]));
    assert_eq!(agent.isolation, "worktree");
  }

  #[test]
  fn settings_list_exposes_builtins_in_contract_order() {
    let cwd = temp_root("builtin-cwd");
    let home = temp_root("builtin-home");
    let result = list_subagents_with_home(&cwd, &home);
    let rows = result.as_array().unwrap();
    let names = rows.iter().map(|row| row["name"].as_str().unwrap()).collect::<Vec<_>>();
    assert_eq!(names, ["explore", "librarian", "oracle", "reviewer", "debugger", "ui-ux"]);
    assert!(rows.iter().all(|row| {
      row["scope"] == "builtin"
        && row["source"] == "builtin"
        && row["editable"] == false
        && row["deletable"] == false
        && row["path"] == format!("builtin:{}", row["name"].as_str().unwrap())
    }));
    let _ = fs::remove_dir_all(cwd);
    let _ = fs::remove_dir_all(home);
  }

  #[test]
  fn settings_list_keeps_builtins_and_markdown_management_rows() {
    let cwd = temp_root("cwd");
    let home = temp_root("home");
    let user = write_agent(&home.join(".modus"), "reviewer", "home modus");
    let workspace = write_agent(&cwd.join(".modus"), "reviewer", "workspace modus");
    write_agent(&home.join(".modus"), "explore", "custom explore");

    let result = list_subagents_with_home(&cwd, &home);
    let rows = result.as_array().unwrap();
    let names = rows.iter().map(|row| row["name"].as_str().unwrap()).collect::<Vec<_>>();
    assert_eq!(&names[..4], ["librarian", "oracle", "debugger", "ui-ux"]);
    assert!(!rows.iter().any(|row| row["path"] == "builtin:explore"));
    let reviewers = rows.iter().filter(|row| row["name"] == "reviewer").collect::<Vec<_>>();
    assert_eq!(reviewers.len(), 2);
    assert_eq!(reviewers[0]["path"], user.to_string_lossy().to_string());
    assert_eq!(reviewers[1]["path"], workspace.to_string_lossy().to_string());
    assert!(rows.iter().any(|row| row["path"] == "builtin:reviewer") == false);
    let _ = fs::remove_dir_all(cwd);
    let _ = fs::remove_dir_all(home);
  }

  #[test]
  fn parses_managed_detail_and_rejects_unmanaged_paths() {
    let cwd = temp_root("detail-cwd");
    let home = temp_root("detail-home");
    let path = write_agent(&cwd.join(".modus"), "security-auditor", "Review auth");
    let detail = get_subagent_with_home(&cwd, &path.to_string_lossy(), &home).unwrap();
    assert_eq!(detail.name, "security-auditor");
    assert_eq!(detail.body, "Review auth");
    assert!(detail.deletable);
    assert!(get_subagent_with_home(&cwd, "/tmp/not-managed.md", &home).is_none());
    let _ = fs::remove_dir_all(cwd);
    let _ = fs::remove_dir_all(home);
  }

  #[test]
  fn creates_updates_and_deletes_workspace_subagent() {
    let cwd = temp_root("crud-cwd");
    let home = temp_root("crud-home");
    let created = create_subagent_with_home(
      &serde_json::json!({
        "cwd": cwd.to_string_lossy(),
        "name": "Security Auditor",
        "description": "Review auth",
        "model": "mock/model",
        "readOnly": true,
        "tools": ["read", "grep"],
        "disallowedTools": ["shell"],
        "isolation": "worktree",
        "body": "SECRET BODY"
      }),
      &home,
    )
    .unwrap();
    assert_eq!(created["name"], "security-auditor");
    assert_eq!(created["scope"], "workspace");
    assert_eq!(created["editable"], true);
    assert_eq!(created["deletable"], true);
    assert!(created.get("body").is_none());
    let path = created["path"].as_str().unwrap().to_string();
    let text = fs::read_to_string(&path).unwrap();
    assert!(text.contains("name: security-auditor"));
    assert!(text.contains("tools: [read, grep]"));

    let updated = update_subagent_with_home(
      &serde_json::json!({
        "cwd": cwd.to_string_lossy(),
        "path": path,
        "name": "Security Auditor",
        "description": "Review payments",
        "model": "inherit",
        "readOnly": false,
        "isolation": "shared",
        "body": "UPDATED BODY"
      }),
      &home,
    )
    .unwrap();
    assert_eq!(updated["description"], "Review payments");
    assert!(updated.get("tools").is_none());

    let remaining = delete_subagent_with_home(
      &serde_json::json!({
        "cwd": cwd.to_string_lossy(),
        "path": updated["path"].as_str().unwrap()
      }),
      &home,
    )
    .unwrap();
    assert!(!remaining.as_array().unwrap().iter().any(|row| row["name"] == "security-auditor"));
    assert!(remaining.as_array().unwrap().iter().any(|row| row["path"] == "builtin:explore"));
    let _ = fs::remove_dir_all(cwd);
    let _ = fs::remove_dir_all(home);
  }

  #[test]
  fn renders_subagent_file() {
    let input = SubagentInput {
      cwd: "/repo",
      scope: "workspace",
      name: "Security Auditor",
      description: "Review auth",
      model: Some("mock/model"),
      read_only: true,
      tools: Some(vec!["read".to_string(), "grep".to_string()]),
      disallowed_tools: Some(vec!["shell".to_string()]),
      isolation: "worktree",
      body: "SECRET BODY",
    };
    let rendered = render_subagent_file(&input);
    assert!(rendered.contains("name: security-auditor"));
    assert!(rendered.contains("tools: [read, grep]"));
    assert!(rendered.contains("disallowedTools: [shell]"));
    assert!(rendered.contains("isolation: worktree"));
    assert!(rendered.ends_with("SECRET BODY\n"));
  }

  #[test]
  fn manifest() {
    assert_eq!(SubagentsPlugin::manifest_definition().provides.len(), 5);
  }
}
