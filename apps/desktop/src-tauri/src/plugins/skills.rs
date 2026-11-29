use modus_plugin_core::{
    CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
    PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::Manager;

pub const SKILLS_PLUGIN_ID: &str = "@modus/skills";
pub const CAPABILITY_LIST: &str = "skills.list";
pub const CAPABILITY_GET: &str = "skills.get";
pub const CAPABILITY_CREATE: &str = "skills.create";

const CAPABILITIES: [&str; 3] = [CAPABILITY_LIST, CAPABILITY_GET, CAPABILITY_CREATE];
const USER_SKILL_FAMILIES: [&str; 2] = [".claude", ".modus"];
const WORKSPACE_SKILL_FAMILIES: [&str; 5] =
    [".agents", ".opencode", ".claude", ".cursor", ".modus"];
const MAX_SKILL_SCAN_DEPTH: usize = 8;
const MAX_SKILL_SCAN_DIRS: usize = 2000;
const MAX_NAME_UTF16: usize = 64;
const MAX_DESCRIPTION_UTF16: usize = 280;
const MAX_BODY_UTF16: usize = 20_000;

fn invalid(channel: &str) -> PluginError {
    PluginError::execution(format!(
        "Invalid IPC payload for {channel}: expected object"
    ))
}

fn io_error(action: &str, error: std::io::Error) -> PluginError {
    PluginError::execution(format!("could not {action}: {error}"))
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum FrontmatterValue {
    Scalar(String),
    List(Vec<String>),
}

fn is_block_scalar_marker(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if first != '|' && first != '>' {
        return false;
    }
    matches!(
        (chars.next(), chars.next()),
        (None, None) | (Some('+' | '-'), None)
    )
}

fn unquote(value: &str) -> String {
    let double = value.starts_with('"') && value.ends_with('"');
    let single = value.starts_with('\'') && value.ends_with('\'');
    if !double && !single {
        return value.to_string();
    }
    if value.len() <= 1 {
        return String::new();
    }
    value[1..value.len() - 1].to_string()
}

fn drop_chars(value: &str, count: usize) -> String {
    value.chars().skip(count).collect()
}

fn collect_indented_block(lines: &[String], start_index: usize) -> (Vec<String>, usize) {
    let mut collected = Vec::new();
    let mut min_indent: Option<usize> = None;
    let mut index = start_index;

    while index < lines.len() {
        let raw = &lines[index];
        if raw.trim().is_empty() {
            if !collected.is_empty() {
                collected.push(String::new());
            }
            index += 1;
            continue;
        }
        let indent = raw
            .chars()
            .take_while(|character| character.is_whitespace())
            .count();
        if indent == 0 {
            break;
        }
        min_indent = Some(min_indent.map_or(indent, |current| current.min(indent)));
        collected.push(raw.trim_end().to_string());
        index += 1;
    }

    let indent = min_indent.unwrap_or(0);
    (
        collected
            .into_iter()
            .map(|line| {
                if line.is_empty() {
                    line
                } else {
                    drop_chars(&line, indent)
                }
            })
            .collect(),
        index,
    )
}

fn fold_block_scalar(lines: &[String]) -> String {
    let joined = lines.join("\n");
    let mut paragraphs: Vec<String> = Vec::new();
    let mut current = String::new();
    for line in joined.split('\n') {
        if line.is_empty() {
            if !current.is_empty() {
                paragraphs.push(current);
                current = String::new();
            }
        } else {
            if !current.is_empty() {
                current.push('\n');
            }
            current.push_str(line);
        }
    }
    if !current.is_empty() {
        paragraphs.push(current);
    }
    paragraphs
        .into_iter()
        .map(|paragraph| paragraph.replace('\n', " "))
        .collect::<Vec<_>>()
        .join("\n\n")
        .trim()
        .to_string()
}

fn fold_plain_scalar(lines: &[String]) -> String {
    lines
        .iter()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn parse_list_item(line: &str) -> Option<&str> {
    let without_indent = line.trim_start();
    let rest = without_indent.strip_prefix('-')?;
    if rest
        .chars()
        .next()
        .is_some_and(|character| character.is_whitespace())
    {
        Some(rest.trim_start())
    } else {
        None
    }
}

fn parse_key_value(line: &str) -> Option<(String, String)> {
    let mut key_end = 0;
    for character in line.chars() {
        if character.is_ascii_alphanumeric() || character == '_' || character == '-' {
            key_end += character.len_utf8();
        } else {
            break;
        }
    }
    if key_end == 0 {
        return None;
    }
    let mut index = key_end;
    while line[index..]
        .chars()
        .next()
        .is_some_and(|character| character.is_whitespace())
    {
        index += line[index..].chars().next()?.len_utf8();
    }
    if !line[index..].starts_with(':') {
        return None;
    }
    index += 1;
    while line[index..]
        .chars()
        .next()
        .is_some_and(|character| character.is_whitespace())
    {
        index += line[index..].chars().next()?.len_utf8();
    }
    Some((
        line[..key_end].to_lowercase(),
        line[index..].trim().to_string(),
    ))
}

fn parse_frontmatter_block(block: &str, body: &str) -> (HashMap<String, FrontmatterValue>, String) {
    let lines: Vec<String> = block
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line).to_string())
        .collect();
    let mut data: HashMap<String, FrontmatterValue> = HashMap::new();
    let mut pending_key: Option<String> = None;
    let mut index = 0;

    while index < lines.len() {
        let raw = &lines[index];
        let line = raw.trim_end();
        if line.trim().is_empty() {
            index += 1;
            continue;
        }

        if let (Some(item), Some(key)) = (parse_list_item(line), pending_key.clone()) {
            let value = unquote(item);
            match data.get_mut(&key) {
                Some(FrontmatterValue::List(items)) => items.push(value),
                _ => {
                    data.insert(key, FrontmatterValue::List(vec![value]));
                }
            }
            index += 1;
            continue;
        }

        let Some((key, rest)) = parse_key_value(line) else {
            index += 1;
            continue;
        };

        if is_block_scalar_marker(&rest) {
            let (scalar, next_index) = collect_indented_block(&lines, index + 1);
            let value = if rest.starts_with('>') {
                fold_block_scalar(&scalar)
            } else {
                scalar.join("\n").trim().to_string()
            };
            data.insert(key, FrontmatterValue::Scalar(value));
            pending_key = None;
            index = next_index;
            continue;
        }

        if rest.is_empty() {
            let (scalar, next_index) = collect_indented_block(&lines, index + 1);
            let has_list_item = scalar.iter().any(|item| parse_list_item(item).is_some());
            if !scalar.is_empty() && !has_list_item {
                data.insert(key, FrontmatterValue::Scalar(fold_plain_scalar(&scalar)));
                pending_key = None;
                index = next_index;
                continue;
            }
            pending_key = Some(key.clone());
            data.insert(key, FrontmatterValue::List(Vec::new()));
            index += 1;
            continue;
        }

        pending_key = None;
        if rest.starts_with('[') && rest.ends_with(']') {
            let items = rest[1..rest.len() - 1]
                .split(',')
                .map(|item| unquote(item.trim()))
                .filter(|item| !item.is_empty())
                .collect::<Vec<_>>();
            data.insert(key, FrontmatterValue::List(items));
        } else {
            data.insert(key, FrontmatterValue::Scalar(unquote(&rest)));
        }
        index += 1;
    }

    (data, body.trim().to_string())
}

fn parse_frontmatter(text: &str) -> (HashMap<String, FrontmatterValue>, String) {
    let stripped = text.strip_prefix('\u{feff}').unwrap_or(text);
    let first_len = if stripped.starts_with("---\r\n") {
        5
    } else if stripped.starts_with("---\n") {
        4
    } else {
        return (HashMap::new(), stripped.to_string());
    };

    let mut offset = first_len;
    for line in stripped[first_len..].split_inclusive('\n') {
        let content = line.trim_end_matches(['\r', '\n']);
        if content == "---" && offset > first_len {
            let block = &stripped[first_len..offset];
            let body = &stripped[offset + line.len()..];
            return parse_frontmatter_block(block, body);
        }
        offset += line.len();
    }
    (HashMap::new(), stripped.to_string())
}

fn scalar<'a>(data: &'a HashMap<String, FrontmatterValue>, key: &str) -> Option<&'a str> {
    match data.get(key) {
        Some(FrontmatterValue::Scalar(value)) => Some(value.as_str()),
        _ => None,
    }
}

fn string_array(data: &HashMap<String, FrontmatterValue>, key: &str) -> Option<Vec<String>> {
    match data.get(key) {
        Some(FrontmatterValue::List(items)) => {
            let items = items
                .iter()
                .filter(|item| !item.trim().is_empty())
                .cloned()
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

fn boolean_value(data: &HashMap<String, FrontmatterValue>, key: &str, fallback: bool) -> bool {
    let Some(value) = scalar(data, key) else {
        return fallback;
    };
    match value.trim().to_lowercase().as_str() {
        "true" => true,
        "false" => false,
        _ => fallback,
    }
}

fn normalize_skill_name(name: &str) -> String {
    let lowered = name.trim().to_lowercase();
    let mut normalized = String::new();
    let mut in_separator = false;
    for character in lowered.chars() {
        if character.is_ascii_alphanumeric() {
            normalized.push(character);
            in_separator = false;
        } else if !in_separator {
            normalized.push('-');
            in_separator = true;
        }
    }
    normalized.trim_matches('-').to_string()
}

fn truncate_utf16(value: &str, limit: usize) -> String {
    let mut used = 0;
    let mut end = value.len();
    for (index, character) in value.char_indices() {
        let width = character.len_utf16();
        if used + width > limit {
            end = index;
            break;
        }
        used += width;
    }
    value[..end].to_string()
}

fn first_non_heading_line(body: &str) -> Option<String> {
    for line in body.split('\n') {
        let trimmed = line.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            let mut value = truncate_utf16(trimmed, 197);
            if trimmed.encode_utf16().count() > 200 {
                value.push('…');
            }
            return Some(value);
        }
    }
    None
}

struct ParsedSkill {
    name: String,
    description: String,
    body: String,
    allow_implicit_invocation: bool,
    allowed_tools: Option<Vec<String>>,
}

fn parse_skill(text: &str, fallback_name: &str) -> ParsedSkill {
    let (data, body) = parse_frontmatter(text);
    let frontmatter_name = scalar(&data, "name")
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let name = normalize_skill_name(frontmatter_name.unwrap_or(fallback_name));
    let frontmatter_description = scalar(&data, "description")
        .map(|value| fold_plain_scalar(&value.split('\n').map(str::to_string).collect::<Vec<_>>()))
        .filter(|value| !value.is_empty());
    let description = frontmatter_description
        .or_else(|| first_non_heading_line(&body))
        .unwrap_or_default();
    let allowed_tools =
        string_array(&data, "allowed-tools").or_else(|| string_array(&data, "tools"));
    ParsedSkill {
        name,
        description,
        body,
        allow_implicit_invocation: boolean_value(&data, "allow-implicit-invocation", true),
        allowed_tools,
    }
}

#[derive(Clone)]
struct Skill {
    name: String,
    description: String,
    scope: &'static str,
    source: String,
    path: String,
    enabled: bool,
    allow_implicit_invocation: bool,
    allowed_tools: Option<Vec<String>>,
    body: String,
}

struct SkillRoot {
    dir: PathBuf,
    source: String,
    scope: &'static str,
}

pub fn default_builtin_skills_dir(resource_dir: Option<PathBuf>) -> PathBuf {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let mut candidates = Vec::new();
    if let Some(resource_dir) = resource_dir {
        candidates.push(resource_dir.join("skills"));
    }
    candidates.push(cwd.join("resources").join("skills"));
    candidates.push(
        cwd.join("apps")
            .join("desktop")
            .join("resources")
            .join("skills"),
    );
    candidates
        .iter()
        .find(|candidate| candidate.exists())
        .cloned()
        .unwrap_or_else(|| cwd.join("resources").join("skills"))
}

fn skill_roots(cwd: &Path, home: &Path, builtin_dir: &Path) -> Vec<SkillRoot> {
    let mut roots = vec![SkillRoot {
        dir: builtin_dir.to_path_buf(),
        source: "builtin".to_string(),
        scope: "builtin",
    }];
    for family in USER_SKILL_FAMILIES {
        roots.push(SkillRoot {
            dir: home.join(family).join("skills"),
            source: family.to_string(),
            scope: "user",
        });
    }
    for family in WORKSPACE_SKILL_FAMILIES {
        roots.push(SkillRoot {
            dir: cwd.join(family).join("skills"),
            source: family.to_string(),
            scope: "workspace",
        });
    }
    roots
}

fn skill_files_in(root: &SkillRoot) -> Vec<(PathBuf, String)> {
    if !root.dir.exists() {
        return Vec::new();
    }
    let mut files = Vec::new();
    let mut pending = VecDeque::from([(root.dir.clone(), 0_usize)]);
    let mut visited = 0;

    while let Some((current, depth)) = pending.pop_front() {
        if visited >= MAX_SKILL_SCAN_DIRS {
            break;
        }
        visited += 1;
        let Ok(entries) = fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            let full = entry.path();
            let Ok(metadata) = fs::metadata(&full) else {
                continue;
            };
            let name = entry.file_name().to_string_lossy().to_string();
            if !metadata.is_dir() {
                let lower = name.to_lowercase();
                if depth == 0 && lower.ends_with(".md") && lower != "readme.md" {
                    let fallback = name.strip_suffix(".md").unwrap_or(&name).to_string();
                    files.push((full, fallback));
                }
                continue;
            }

            let skill_file = full.join("SKILL.md");
            if skill_file.exists() {
                files.push((skill_file, name.clone()));
            }
            if depth < MAX_SKILL_SCAN_DEPTH {
                pending.push_back((full, depth + 1));
            }
        }
    }
    files
}

fn load_skill_from_file(path: &Path, fallback_name: &str, root: &SkillRoot) -> Option<Skill> {
    let bytes = fs::read(path).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let parsed = parse_skill(&text, fallback_name);
    if parsed.name.is_empty() {
        return None;
    }
    Some(Skill {
        name: parsed.name,
        description: parsed.description,
        scope: root.scope,
        source: root.source.clone(),
        path: path.to_string_lossy().to_string(),
        enabled: true,
        allow_implicit_invocation: parsed.allow_implicit_invocation,
        allowed_tools: parsed.allowed_tools,
        body: parsed.body,
    })
}

fn load_workspace_skills(cwd: &Path, home: &Path, builtin_dir: &Path) -> Vec<Skill> {
    let mut skills = Vec::new();
    for root in skill_roots(cwd, home, builtin_dir) {
        for (path, fallback) in skill_files_in(&root) {
            if let Some(skill) = load_skill_from_file(&path, &fallback, &root) {
                skills.push(skill);
            }
        }
    }
    let overridden_builtin_names = skills
        .iter()
        .filter(|skill| skill.scope != "builtin")
        .map(|skill| skill.name.clone())
        .collect::<std::collections::HashSet<_>>();
    skills.retain(|skill| {
        skill.scope != "builtin" || !overridden_builtin_names.contains(&skill.name)
    });
    skills.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.path.cmp(&b.path)));
    skills
}

fn skill_value(skill: &Skill, include_body: bool) -> Value {
    let mut object = serde_json::Map::new();
    object.insert("name".to_string(), Value::String(skill.name.clone()));
    object.insert(
        "description".to_string(),
        Value::String(skill.description.clone()),
    );
    object.insert("scope".to_string(), Value::String(skill.scope.to_string()));
    object.insert("source".to_string(), Value::String(skill.source.clone()));
    object.insert("path".to_string(), Value::String(skill.path.clone()));
    object.insert("enabled".to_string(), Value::Bool(skill.enabled));
    object.insert(
        "allowImplicitInvocation".to_string(),
        Value::Bool(skill.allow_implicit_invocation),
    );
    if let Some(allowed_tools) = &skill.allowed_tools {
        object.insert(
            "allowedTools".to_string(),
            Value::Array(allowed_tools.iter().cloned().map(Value::String).collect()),
        );
    }
    if include_body {
        object.insert("body".to_string(), Value::String(skill.body.clone()));
    }
    Value::Object(object)
}

fn home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

fn cwd_input(input: &Value, channel: &str) -> PluginResult<PathBuf> {
    let Some(cwd) = input.as_str().map(str::trim).filter(|cwd| !cwd.is_empty()) else {
        return Err(invalid(channel));
    };
    Ok(PathBuf::from(cwd))
}

fn list_skills(input: &Value, builtin_dir: &Path) -> PluginResult<Value> {
    let cwd = cwd_input(input, "skills:list")?;
    let skills = load_workspace_skills(&cwd, &home_dir(), builtin_dir);
    Ok(Value::Array(
        skills
            .iter()
            .map(|skill| skill_value(skill, false))
            .collect(),
    ))
}

fn get_skill(input: &Value, builtin_dir: &Path) -> PluginResult<Value> {
    let Some(object) = input.as_object() else {
        return Err(invalid("skills:get"));
    };
    let Some(cwd) = object
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|cwd| !cwd.is_empty())
    else {
        return Err(invalid("skills:get"));
    };
    let Some(path) = object
        .get("path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|path| !path.is_empty())
    else {
        return Err(invalid("skills:get"));
    };
    let skill = load_workspace_skills(Path::new(cwd), &home_dir(), builtin_dir)
        .into_iter()
        .find(|skill| skill.path == path);
    Ok(skill
        .as_ref()
        .map_or(Value::Null, |skill| skill_value(skill, true)))
}

fn frontmatter_scalar(value: &str) -> String {
    value
        .replace("\r\n", " ")
        .replace('\n', " ")
        .trim()
        .to_string()
}

fn default_skill_body(name: &str) -> String {
    format!(
        "# {name}\n\nDescribe what this skill does and when the agent should use it.\n\n## Steps\n\n1. First, …\n2. Then, …\n\n## Guidelines\n\n- Be specific about the expected output.\n- Reference the tools or files this skill should touch.\n"
    )
}

fn skill_template(name: &str, description: &str, body: &str) -> String {
    let body = if body.trim().is_empty() {
        default_skill_body(name)
    } else {
        body.trim().to_string()
    };
    format!(
        "---\nname: {name}\ndescription: {}\n---\n\n{}\n",
        frontmatter_scalar(description),
        body
    )
}

fn create_skill(input: &Value) -> PluginResult<Value> {
    let Some(object) = input.as_object() else {
        return Err(invalid("skills:create"));
    };
    let string_field = |key: &str| object.get(key).and_then(Value::as_str).map(str::trim);
    let Some(cwd) = string_field("cwd").filter(|value| !value.is_empty()) else {
        return Err(invalid("skills:create"));
    };
    let Some(name_input) = string_field("name").filter(|value| !value.is_empty()) else {
        return Err(invalid("skills:create"));
    };
    let Some(description_input) = object.get("description").and_then(Value::as_str) else {
        return Err(invalid("skills:create"));
    };
    let Some(body_input) = object.get("body").and_then(Value::as_str) else {
        return Err(invalid("skills:create"));
    };
    let description = description_input.trim();
    let body = body_input.trim();
    if name_input.encode_utf16().count() > MAX_NAME_UTF16
        || description.encode_utf16().count() > MAX_DESCRIPTION_UTF16
        || body.is_empty()
        || body.encode_utf16().count() > MAX_BODY_UTF16
    {
        return Err(invalid("skills:create"));
    }

    let name = normalize_skill_name(name_input);
    if name.is_empty() {
        return Err(PluginError::execution(
            "Skill name must contain at least one letter or number.",
        ));
    }
    let directory = Path::new(cwd).join(".modus").join("skills").join(&name);
    let file = directory.join("SKILL.md");
    if file.exists() {
        return Err(PluginError::execution(format!(
            "A skill named \"{name}\" already exists in this workspace."
        )));
    }
    fs::create_dir_all(&directory).map_err(|error| io_error("create skill directory", error))?;
    fs::write(&file, skill_template(&name, description, body))
        .map_err(|error| io_error("create skill", error))?;

    Ok(serde_json::json!({
      "name": name,
      "description": description,
      "scope": "workspace",
      "source": ".modus",
      "path": file.to_string_lossy(),
      "enabled": true,
      "allowImplicitInvocation": true,
    }))
}

#[derive(Clone, Copy)]
enum SkillsCapabilityKind {
    List,
    Get,
    Create,
}

struct SkillsCapability {
    kind: SkillsCapabilityKind,
    builtin_dir: PathBuf,
}

impl CapabilityImplementation for SkillsCapability {
    fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
        Box::pin(async move {
            match self.kind {
                SkillsCapabilityKind::List => list_skills(&context, &self.builtin_dir),
                SkillsCapabilityKind::Get => get_skill(&context, &self.builtin_dir),
                SkillsCapabilityKind::Create => create_skill(&context),
            }
        })
    }
}

pub struct SkillsPlugin {
    builtin_dir: PathBuf,
}

impl SkillsPlugin {
    pub fn new(app: tauri::AppHandle) -> Self {
        Self {
            builtin_dir: default_builtin_skills_dir(app.path().resource_dir().ok()),
        }
    }

    #[cfg(test)]
    fn with_builtin_dir(builtin_dir: PathBuf) -> Self {
        Self { builtin_dir }
    }

    fn manifest_definition() -> PluginManifest {
        PluginManifest {
            id: SKILLS_PLUGIN_ID.to_string(),
            name: "Modus Skills".to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            author: "Modus contributors".to_string(),
            description: "Workspace skill discovery, inspection, and scaffolding".to_string(),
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

impl ModusPlugin for SkillsPlugin {
    fn manifest(&self) -> PluginManifest {
        Self::manifest_definition()
    }

    fn providers(&self) -> Vec<PluginCapabilityProvider> {
        CAPABILITIES
            .iter()
            .map(|capability| {
                let kind = match *capability {
                    CAPABILITY_LIST => SkillsCapabilityKind::List,
                    CAPABILITY_GET => SkillsCapabilityKind::Get,
                    CAPABILITY_CREATE => SkillsCapabilityKind::Create,
                    _ => unreachable!("unmapped skills capability"),
                };
                PluginCapabilityProvider {
                    capability_id: (*capability).to_string(),
                    capability_api_version: "1.0.0".to_string(),
                    implementation: Arc::new(SkillsCapability {
                        kind,
                        builtin_dir: self.builtin_dir.clone(),
                    }),
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("modus-skills-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn write_skill(root: &Path, name: &str, text: &str) {
        let dir = root.join(name);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("SKILL.md"), text).unwrap();
    }

    #[test]
    fn parses_frontmatter_scalars_lists_and_blocks() {
        let (data, body) = parse_frontmatter(
            "---\nname: code-review\ndescription: Review a diff\n---\nDo the thing.",
        );
        assert_eq!(scalar(&data, "name"), Some("code-review"));
        assert_eq!(body, "Do the thing.");

        let (data, _) = parse_frontmatter("---\nallowed-tools: [read, grep]\n---\nx");
        assert_eq!(
            string_array(&data, "allowed-tools"),
            Some(vec!["read".to_string(), "grep".to_string()])
        );
        let (data, _) = parse_frontmatter("---\nallowed-tools:\n  - read\n  - grep\n---\nx");
        assert_eq!(
            string_array(&data, "allowed-tools"),
            Some(vec!["read".to_string(), "grep".to_string()])
        );

        let (data, _) =
            parse_frontmatter("---\ndescription: |\n  Read carefully.\n  Return findings.\n---\nx");
        assert_eq!(
            scalar(&data, "description"),
            Some("Read carefully.\nReturn findings.")
        );
        let (data, _) =
            parse_frontmatter("---\ndescription: >\n  Read carefully.\n  Return findings.\n---\nx");
        assert_eq!(
            scalar(&data, "description"),
            Some("Read carefully. Return findings.")
        );
    }

    #[test]
    fn parses_multiline_plain_description_and_fallbacks() {
        let (data, _) = parse_frontmatter(
            "---\ndescription:\n  React patterns.\n  Includes React 19.\nlicense: MIT\n---\nx",
        );
        assert_eq!(
            scalar(&data, "description"),
            Some("React patterns. Includes React 19.")
        );
        assert_eq!(scalar(&data, "license"), Some("MIT"));

        let skill = parse_skill("# Heading\n\nThis explains the skill.", "my-skill");
        assert_eq!(skill.name, "my-skill");
        assert_eq!(skill.description, "This explains the skill.");
        assert_eq!(
            normalize_skill_name("  Improve  Codebase Architecture "),
            "improve-codebase-architecture"
        );
    }

    #[test]
    fn discovers_flat_nested_user_workspace_and_overridden_builtins() {
        let cwd = temp_root("cwd");
        let home = temp_root("home");
        let builtin = temp_root("builtin");
        write_skill(
            &builtin,
            "browser",
            "---\nname: browser\ndescription: Builtin\n---\nBUILTIN",
        );
        write_skill(
            &cwd.join(".modus").join("skills"),
            "browser",
            "---\nname: browser\ndescription: Workspace\n---\nWORKSPACE",
        );
        write_skill(
            &cwd.join(".modus").join("skills").join("engineering"),
            "review",
            "---\ndescription: Nested review\n---\nbody",
        );
        fs::create_dir_all(cwd.join(".cursor").join("skills")).unwrap();
        fs::write(
            cwd.join(".cursor").join("skills").join("explain.md"),
            "---\ndescription: Explain code\n---\nbody",
        )
        .unwrap();
        write_skill(
            &home.join(".modus").join("skills"),
            "grill-me",
            "---\ndescription: Interview\n---\nx",
        );

        let skills = load_workspace_skills(&cwd, &home, &builtin);
        assert_eq!(
            skills
                .iter()
                .filter(|skill| skill.name == "browser")
                .count(),
            1
        );
        let browser = skills.iter().find(|skill| skill.name == "browser").unwrap();
        assert_eq!(browser.scope, "workspace");
        assert_eq!(browser.description, "Workspace");
        assert!(skills.iter().any(|skill| skill.name == "review"));
        assert!(skills.iter().any(|skill| skill.name == "explain"));
        assert!(
            skills
                .iter()
                .any(|skill| skill.scope == "user" && skill.name == "grill-me")
        );
        let _ = fs::remove_dir_all(cwd);
        let _ = fs::remove_dir_all(home);
        let _ = fs::remove_dir_all(builtin);
    }

    #[test]
    fn creates_skill_with_template_and_rejects_conflict() {
        let root = temp_root("create");
        let created = create_skill(&serde_json::json!({
          "cwd": root.to_string_lossy(),
          "name": "Code Review",
          "description": "Review code changes",
          "body": "# Code Review\n\nUse this skill.",
        }))
        .unwrap();
        assert_eq!(created["name"], "code-review");
        let path = PathBuf::from(created["path"].as_str().unwrap());
        let text = fs::read_to_string(path).unwrap();
        assert!(text.contains("name: code-review"));
        assert!(text.contains("description: Review code changes"));
        assert!(text.contains("# Code Review\n\nUse this skill."));
        assert!(
            create_skill(&serde_json::json!({
              "cwd": root.to_string_lossy(),
              "name": "Code Review",
              "description": "Again",
              "body": "body",
            }))
            .is_err()
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn keeps_same_name_skills_ordered_by_path_and_controls_detail_body() {
        let cwd = temp_root("duplicates");
        let home = temp_root("duplicates-home");
        let builtin = temp_root("duplicates-builtin");
        write_skill(
            &cwd.join(".cursor").join("skills"),
            "review",
            "---\ndescription: from cursor\n---\na",
        );
        write_skill(
            &cwd.join(".modus").join("skills"),
            "review",
            "---\ndescription: from modus\n---\nb",
        );

        let skills = load_workspace_skills(&cwd, &home, &builtin);
        let review = skills.iter().filter(|skill| skill.name == "review").collect::<Vec<_>>();
        assert_eq!(review.len(), 2);
        assert!(review[0].path.contains(".cursor"));
        assert!(review[1].path.contains(".modus"));
        assert!(skill_value(review[0], false).get("body").is_none());
        assert_eq!(skill_value(review[0], true)["body"], "a");
        let _ = fs::remove_dir_all(cwd);
        let _ = fs::remove_dir_all(home);
        let _ = fs::remove_dir_all(builtin);
    }

    #[test]
    fn parses_no_frontmatter_body_and_implicit_invocation() {
        let (data, body) = parse_frontmatter("# Title\n\nbody");
        assert!(data.is_empty());
        assert_eq!(body, "# Title\n\nbody");
        let skill = parse_skill(
            "---\nname: quiet\ndescription: Manual only\nallow-implicit-invocation: false\n---\nx",
            "fallback",
        );
        assert!(!skill.allow_implicit_invocation);
    }

    #[test]
    fn plugin_can_be_constructed_with_custom_builtin_dir() {
        let plugin = SkillsPlugin::with_builtin_dir(PathBuf::from("builtin"));
        assert_eq!(plugin.manifest().id, SKILLS_PLUGIN_ID);
    }

    #[test]
    fn manifest() {
        assert_eq!(SkillsPlugin::manifest_definition().provides.len(), 3);
    }
}
