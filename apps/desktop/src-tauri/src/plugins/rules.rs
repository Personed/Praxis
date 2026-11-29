use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const RULES_PLUGIN_ID: &str = "@modus/rules";
pub const CAPABILITY_LIST: &str = "rules.list";
pub const CAPABILITY_GET_AGENTS: &str = "rules.get-agents";
pub const CAPABILITY_SAVE_AGENTS: &str = "rules.save-agents";

const CAPABILITIES: [&str; 3] = [CAPABILITY_LIST, CAPABILITY_GET_AGENTS, CAPABILITY_SAVE_AGENTS];
const MAX_RULE_FILES: usize = 50;
const MAX_CONTENT_UTF16: usize = 200_000;

const EXAMPLE_AGENTS_MD: &str = r#"# Project rules

## Goal
Help ship clear, reviewable changes for this repository.

## Style
- Prefer small, focused diffs over broad rewrites.
- Match existing naming, file layout, and comment tone.
- Keep explanations short; put detail in code or tests when needed.

## Do
- Run the project's usual checks before claiming work is done.
- Ask before destructive git or deploy actions.
- Leave TODOs only when the follow-up is concrete.

## Don't
- Commit secrets, credentials, or generated noise.
- Refactor unrelated files while fixing a bug.
- Invent APIs or config keys that are not in the repo.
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

fn strip_outer_quote_once(value: &str) -> &str {
  let without_prefix = if value.starts_with('"') || value.starts_with('\'') {
    &value[1..]
  } else {
    value
  };
  if without_prefix.ends_with('"') || without_prefix.ends_with('\'') {
    &without_prefix[..without_prefix.len() - 1]
  } else {
    without_prefix
  }
}

fn parse_mdc_frontmatter(text: &str) -> (HashMap<String, String>, &str) {
  let first_len = if text.starts_with("---\r\n") {
    5
  } else if text.starts_with("---\n") {
    4
  } else {
    return (HashMap::new(), text);
  };

  let mut offset = first_len;
  for line in text[first_len..].split_inclusive('\n') {
    let content = line.trim_end_matches(['\r', '\n']);
    if content == "---" && offset > first_len {
      let frontmatter = &text[first_len..offset];
      let body = &text[offset + line.len()..];
      let mut data = HashMap::new();
      for item in frontmatter.lines() {
        let Some(separator) = item.find(':') else {
          continue;
        };
        if separator == 0 {
          continue;
        }
        let key = item[..separator].trim();
        let value = strip_outer_quote_once(item[separator + 1..].trim());
        if !key.is_empty() {
          data.insert(key.to_string(), value.to_string());
        }
      }
      return (data, body);
    }
    offset += line.len();
  }
  (HashMap::new(), text)
}

fn rule_mode(data: &HashMap<String, String>) -> &'static str {
  if data
    .get("alwaysApply")
    .is_some_and(|value| value.eq_ignore_ascii_case("true"))
  {
    "always"
  } else if data.get("globs").is_some_and(|value| !value.trim().is_empty()) {
    "glob"
  } else if data
    .get("description")
    .is_some_and(|value| !value.trim().is_empty())
  {
    "intelligent"
  } else {
    "manual"
  }
}

fn file_size(path: &Path) -> Option<u64> {
  let metadata = fs::metadata(path).ok()?;
  metadata.is_file().then_some(metadata.len())
}

fn collect_mdc_files(dir: &Path, depth: usize, output: &mut Vec<PathBuf>) {
  if depth > 3 {
    return;
  }
  let Ok(entries) = fs::read_dir(dir) else {
    return;
  };
  for entry in entries.flatten() {
    let path = entry.path();
    let Ok(kind) = entry.file_type() else {
      continue;
    };
    if kind.is_dir() {
      collect_mdc_files(&path, depth + 1, output);
    } else if kind.is_file() && entry.file_name().to_string_lossy().ends_with(".mdc") {
      output.push(path);
    }
  }
}

fn rel_path(root: &Path, path: &Path) -> String {
  path
    .strip_prefix(root)
    .unwrap_or(path)
    .to_string_lossy()
    .replace('\\', "/")
}

fn list_rules(cwd: &Path) -> Vec<Value> {
  let mut rules = Vec::new();
  let plain_files = [
    ("AGENTS.md", "agents-md"),
    ("CLAUDE.md", "claude-md"),
    (".cursorrules", "cursorrules"),
  ];
  for (name, source) in plain_files {
    let path = cwd.join(name);
    if let Some(size) = file_size(&path) {
      rules.push(serde_json::json!({
        "path": path.to_string_lossy(),
        "relPath": name,
        "source": source,
        "mode": "always",
        "size": size,
      }));
    }
  }

  let mut files = Vec::new();
  collect_mdc_files(&cwd.join(".cursor").join("rules"), 0, &mut files);
  files.sort();
  for path in files.into_iter().take(MAX_RULE_FILES) {
    let Some(size) = file_size(&path) else {
      continue;
    };
    let data = fs::read_to_string(&path)
      .map(|text| parse_mdc_frontmatter(&text).0)
      .unwrap_or_default();
    let mut item = serde_json::json!({
      "path": path.to_string_lossy(),
      "relPath": rel_path(cwd, &path),
      "source": "cursor-rule",
      "mode": rule_mode(&data),
      "size": size,
    });
    if let Some(description) = data
      .get("description")
      .map(|value| value.trim())
      .filter(|value| !value.is_empty())
    {
      item["description"] = Value::String(description.to_string());
    }
    if let Some(globs) = data
      .get("globs")
      .map(|value| value.trim())
      .filter(|value| !value.is_empty())
    {
      item["globs"] = Value::String(globs.to_string());
    }
    rules.push(item);
  }
  rules
}

fn agents_state(cwd: &Path) -> Value {
  let path = cwd.join("AGENTS.md");
  let exists = file_size(&path).is_some();
  let content = if exists {
    fs::read_to_string(&path).unwrap_or_default()
  } else {
    String::new()
  };
  serde_json::json!({
    "path": path.to_string_lossy(),
    "relPath": "AGENTS.md",
    "exists": exists,
    "content": content,
    "example": EXAMPLE_AGENTS_MD,
  })
}

fn save_agents(input: &Value) -> PluginResult<Value> {
  let Some(object) = input.as_object() else {
    return Err(invalid_input("rules:save-agents"));
  };
  let Some(cwd) = object
    .get("cwd")
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|cwd| !cwd.is_empty())
  else {
    return Err(invalid_input("rules:save-agents"));
  };
  let Some(content) = object.get("content").and_then(Value::as_str) else {
    return Err(invalid_input("rules:save-agents"));
  };
  if content.encode_utf16().count() > MAX_CONTENT_UTF16 {
    return Err(invalid_input("rules:save-agents"));
  }
  let path = Path::new(cwd).join("AGENTS.md");
  fs::write(&path, content)
    .map_err(|error| PluginError::execution(format!("could not save workspace rules: {error}")))?;
  Ok(agents_state(Path::new(cwd)))
}

#[derive(Clone, Copy)]
enum RulesCapabilityKind {
  List,
  GetAgents,
  SaveAgents,
}

struct RulesCapability {
  kind: RulesCapabilityKind,
}

impl CapabilityImplementation for RulesCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        RulesCapabilityKind::List => Ok(Value::Array(list_rules(&cwd_input(
          &context,
          "rules:list",
        )?))),
        RulesCapabilityKind::GetAgents => Ok(agents_state(&cwd_input(
          &context,
          "rules:get-agents",
        )?)),
        RulesCapabilityKind::SaveAgents => save_agents(&context),
      }
    })
  }
}

pub struct RulesPlugin;

impl RulesPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: RULES_PLUGIN_ID.to_string(),
      name: "Modus Rules".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Workspace rule discovery and AGENTS.md editing".to_string(),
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

impl ModusPlugin for RulesPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| {
        let kind = match *capability {
          CAPABILITY_LIST => RulesCapabilityKind::List,
          CAPABILITY_GET_AGENTS => RulesCapabilityKind::GetAgents,
          CAPABILITY_SAVE_AGENTS => RulesCapabilityKind::SaveAgents,
          _ => unreachable!("unmapped rules capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(RulesCapability { kind }),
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
      "modus-rules-test-{name}-{}",
      std::process::id()
    ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root
  }

  #[test]
  fn frontmatter_modes() {
    let (data, body) = parse_mdc_frontmatter("---\nalwaysApply: true\ndescription: 'x'\n---\nbody");
    assert_eq!(rule_mode(&data), "always");
    assert_eq!(body, "body");

    let (data, _) = parse_mdc_frontmatter("---\nglobs: src/**\n---\n");
    assert_eq!(rule_mode(&data), "glob");
    assert_eq!(rule_mode(&HashMap::new()), "manual");

    // The TypeScript regular expression requires a line ending before the
    // closing delimiter, so an immediately closing empty block is body text.
    let (data, body) = parse_mdc_frontmatter("---
---
body");
    assert!(data.is_empty());
    assert_eq!(body, "---
---
body");
  }

  #[test]
  fn frontmatter_quote_stripping_matches_single_outer_characters() {
    assert_eq!(strip_outer_quote_once("'x'"), "x");
    assert_eq!(strip_outer_quote_once("''x''"), "'x'");
    assert_eq!(strip_outer_quote_once("\"x\""), "x");
  }

  #[test]
  fn lists_plain_and_cursor_rules_with_metadata() {
    let root = temp_root("list");
    fs::write(root.join("AGENTS.md"), "agents").unwrap();
    let cursor = root.join(".cursor").join("rules");
    fs::create_dir_all(&cursor).unwrap();
    fs::write(cursor.join("a.mdc"), "---\nglobs: src/**\n---\nbody").unwrap();

    let rules = list_rules(&root);
    assert_eq!(rules.len(), 2);
    assert_eq!(rules[0]["source"], "agents-md");
    assert_eq!(rules[1]["mode"], "glob");
    assert_eq!(rules[1]["relPath"], ".cursor/rules/a.mdc");
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn agents_state_round_trips_save() {
    let root = temp_root("save");
    let initial = agents_state(&root);
    assert_eq!(initial["exists"], false);
    assert_eq!(initial["example"], EXAMPLE_AGENTS_MD);

    let saved = save_agents(&serde_json::json!({
      "cwd": root.to_string_lossy(),
      "content": "rules",
    }))
    .unwrap();
    assert_eq!(saved["exists"], true);
    assert_eq!(saved["content"], "rules");
    assert_eq!(fs::read_to_string(root.join("AGENTS.md")).unwrap(), "rules");
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn save_rejects_invalid_input_and_oversize_content() {
    assert!(save_agents(&serde_json::json!({ "cwd": "/tmp" })).is_err());
    assert!(save_agents(&serde_json::json!({
      "cwd": "/tmp",
      "content": "x".repeat(MAX_CONTENT_UTF16 + 1),
    }))
    .is_err());
  }

  #[test]
  fn manifest_exposes_rules_capabilities() {
    let manifest = RulesPlugin::manifest_definition();
    let provided = manifest
      .provides
      .iter()
      .map(|provision| provision.capability.as_str())
      .collect::<Vec<_>>();
    assert_eq!(provided, CAPABILITIES);
  }
}
