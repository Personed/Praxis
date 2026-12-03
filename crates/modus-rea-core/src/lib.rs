use serde_json::{Map, Value};

pub const MAX_REA_WORKERS: usize = 4;
pub const REA_QUEUED_CALLS_PER_WORKER: usize = 4;
pub const MAX_REA_CATALOG_PAGE_SIZE: usize = 10;
pub const MAX_REA_RESULT_BYTES: usize = 256 * 1024;
pub const MAX_REA_METADATA_BYTES: usize = 16 * 1024;
const RESULT_TRUNCATION_MARKER: &str = "\n[REA result truncated]";

fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}
fn js_trim(v: &str) -> &str {
    v.trim_matches(is_js_whitespace)
}
fn utf16_len(v: &str) -> usize {
    v.encode_utf16().count()
}
fn utf16_slice(v: &str, len: usize) -> String {
    let mut count = 0;
    let mut out = String::new();
    for c in v.chars() {
        let n = c.len_utf16();
        if count + n > len {
            break;
        };
        out.push(c);
        count += n
    }
    out
}
fn json_string(value: &Value) -> String {
    serde_json::to_string(value).unwrap()
}
pub fn owner_key(session_id: &str, generation: &str) -> String {
    serde_json::to_string(&serde_json::json!([session_id, generation])).unwrap()
}

pub fn safe_environment(env: &Map<String, Value>, npm_cache_directory: &str) -> Map<String, Value> {
    let allowed = [
        "PATH",
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "SystemRoot",
        "WINDIR",
        "PATHEXT",
        "ComSpec",
    ];
    let providers = [
        "GHIDRA_INSTALL_DIR",
        "JAVA_HOME",
        "REA_ANALYSIS_PROVIDER",
        "REA_IDA_MCP_CONFIG",
        "REA_JADX_MCP_JAR",
    ];
    let mut out = Map::new();
    for key in allowed {
        if let Some(v) = env
            .get(key)
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
        {
            out.insert(key.into(), v.into());
        }
    }
    for key in providers {
        if let Some(v) = env
            .get(key)
            .and_then(Value::as_str)
            .filter(|v| !js_trim(v).is_empty())
        {
            out.insert(key.into(), v.into());
        }
    }
    out.insert("npm_config_cache".into(), npm_cache_directory.into());
    out
}

pub fn normalize_tools(tools: &[Value]) -> Vec<Value> {
    tools
        .iter()
        .map(|tool| {
            let mut out = Map::new();
            for k in ["name", "description", "inputSchema"] {
                out.insert(k.into(), tool.get(k).cloned().unwrap_or(Value::Null));
            }
            Value::Object(out)
        })
        .collect()
}

pub fn json_byte_length(value: &Value) -> usize {
    json_string(value).len()
}

fn field(value: Option<&Value>) -> String {
    value
        .and_then(Value::as_str)
        .map(|v| utf16_slice(v, 512))
        .unwrap_or_default()
}
fn text_item(type_: &str, text: &str) -> Value {
    let mut item = Map::new();
    item.insert("type".into(), type_.into());
    item.insert("text".into(), text.into());
    Value::Object(item)
}

pub fn bounded_result(result: &Value) -> Value {
    if json_byte_length(result) <= MAX_REA_RESULT_BYTES {
        return result.clone();
    }
    let mut bounded = Map::new();
    if let Some(v) = result.get("isError").filter(|v| v.is_boolean()) {
        bounded.insert("isError".into(), v.clone());
    }
    if result.get("_meta").map(json_byte_length).unwrap_or(0) <= MAX_REA_METADATA_BYTES
        && let Some(v) = result.get("_meta")
    {
        bounded.insert("_meta".into(), v.clone());
    }
    if result
        .get("structuredContent")
        .map(json_byte_length)
        .unwrap_or(0)
        <= MAX_REA_METADATA_BYTES
        && let Some(v) = result.get("structuredContent")
    {
        bounded.insert("structuredContent".into(), v.clone());
    }
    let unknown = "[REA content block omitted: unknown or future block type]";
    let mut rendered = Vec::new();
    for item in result
        .get("content")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        let type_ = item.get("type").and_then(Value::as_str).unwrap_or("");
        let text = match type_ {
            "text" => item
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned(),
            "image" => format!("[Image omitted; mimeType={}; base64 data omitted]", {
                let f = field(item.get("mimeType"));
                if f.is_empty() { "unknown".into() } else { f }
            }),
            "audio" => format!("[Audio omitted; mimeType={}; base64 data omitted]", {
                let f = field(item.get("mimeType"));
                if f.is_empty() { "unknown".into() } else { f }
            }),
            "resource_link" => format!(
                "[Resource link metadata; uri={}; name={}; mimeType={}; description={}]",
                field(item.get("uri")),
                field(item.get("name")),
                field(item.get("mimeType")),
                field(item.get("description"))
            ),
            "resource" => {
                let r = item.get("resource").cloned().unwrap_or(Value::Null);
                if r.get("text").is_some() {
                    format!(
                        "[Embedded resource text; uri={}; mimeType={}]\n{}",
                        field(r.get("uri")),
                        field(r.get("mimeType")),
                        r.get("text").and_then(Value::as_str).unwrap_or("")
                    )
                } else {
                    format!(
                        "[Embedded resource omitted; uri={}; mimeType={}; blob data omitted]",
                        field(r.get("uri")),
                        field(r.get("mimeType"))
                    )
                }
            }
            _ => unknown.to_owned(),
        };
        rendered.push(text);
    }
    if rendered.iter().any(|v| v == unknown) {
        rendered.insert(0, unknown.to_owned())
    }
    let text = rendered.join("\n\n");
    let make = |prefix: &str, marker: &str| {
        let mut out = bounded.clone();
        out.insert(
            "content".into(),
            vec![text_item("text", &format!("{prefix}{marker}"))].into(),
        );
        Value::Object(out)
    };
    let mut low = 0usize;
    let mut high = utf16_len(&text);
    let mut best = make("", RESULT_TRUNCATION_MARKER.trim_start());
    while low <= high {
        let midpoint = (low + high) / 2;
        let mut prefix = utf16_slice(&text, midpoint);
        // utf16_slice never emits a lone trailing surrogate, matching the TS adjustment.
        if prefix.is_empty() && midpoint > 0 {
            prefix = utf16_slice(&text, midpoint)
        }
        let candidate = make(&prefix, RESULT_TRUNCATION_MARKER);
        if json_byte_length(&candidate) <= MAX_REA_RESULT_BYTES {
            best = candidate;
            low = midpoint + 1
        } else {
            if midpoint == 0 {
                break;
            };
            high = midpoint - 1
        }
    }
    best
}

fn lower(v: &str) -> String {
    v.to_lowercase()
}
pub fn rea_catalog_page(tools: &[Value], query: &Value) -> Value {
    let search = query
        .get("query")
        .and_then(Value::as_str)
        .map(|v| lower(js_trim(v)))
        .unwrap_or_default();
    let filtered: Vec<Value> = tools
        .iter()
        .filter(|tool| {
            search.is_empty()
                || lower(tool.get("name").and_then(Value::as_str).unwrap_or("")).contains(&search)
                || lower(
                    tool.get("description")
                        .and_then(Value::as_str)
                        .unwrap_or(""),
                )
                .contains(&search)
        })
        .cloned()
        .collect();
    let num = |key: &str, default: f64| {
        query
            .get(key)
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .unwrap_or(default)
    };
    let offset = num("offset", 0.0).trunc().max(0.0) as usize;
    let limit = num("limit", MAX_REA_CATALOG_PAGE_SIZE as f64)
        .trunc()
        .clamp(1.0, MAX_REA_CATALOG_PAGE_SIZE as f64) as usize;
    let page: Vec<Value> = filtered.iter().skip(offset).take(limit).cloned().collect();
    let mut out = Map::new();
    out.insert("offset".into(), offset.into());
    out.insert("limit".into(), limit.into());
    out.insert("total".into(), filtered.len().into());
    out.insert("tools".into(), page.into());
    Value::Object(out)
}

pub fn rea_worker_admission(has_active: bool, has_retired: bool, worker_count: usize) -> Value {
    let error = if has_active {
        None
    } else if has_retired {
        Some("REA worker is closing; retry after cleanup completes.")
    } else if worker_count >= MAX_REA_WORKERS {
        Some("REA worker capacity is busy; retry after another session closes.")
    } else {
        None
    };
    let mut out = Map::new();
    out.insert("allowed".into(), error.is_none().into());
    if let Some(e) = error {
        out.insert("error".into(), e.into());
    };
    Value::Object(out)
}
pub fn rea_call_admission(call_active: bool, queued_calls: usize) -> Value {
    let busy = call_active && queued_calls >= REA_QUEUED_CALLS_PER_WORKER;
    let mut out = Map::new();
    out.insert("allowed".into(), (!busy).into());
    if busy {
        out.insert(
            "error".into(),
            "REA worker is busy; retry the call later.".into(),
        );
    };
    Value::Object(out)
}

pub fn is_supported_node_version(version: &str) -> bool {
    let v = js_trim(version);
    let v = v.strip_prefix('v').unwrap_or(v);
    let mut parts = v.split('.');
    let (Some(major), Some(minor), Some(patch)) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    if !major.chars().all(|c| c.is_ascii_digit())
        || major.is_empty()
        || !minor.chars().all(|c| c.is_ascii_digit())
        || minor.is_empty()
    {
        return false;
    }
    let patch_digits: String = patch.chars().take_while(|c| c.is_ascii_digit()).collect();
    if patch_digits.is_empty() {
        return false;
    }
    let (Ok(major), Ok(minor)) = (major.parse::<u32>(), minor.parse::<u32>()) else {
        return false;
    };
    if major == 22 {
        minor >= 19
    } else if major == 24 {
        minor >= 11
    } else {
        major >= 26
    }
}

pub fn version_token(output: &str) -> String {
    let v = js_trim(output);
    let mut end = 0;
    let mut dots = 0;
    let chars: Vec<char> = v.chars().collect();
    let mut i = usize::from(chars.first() == Some(&'v'));
    if i == chars.len() || !chars[i].is_ascii_digit() {
        return "unknown".into();
    }
    while i < chars.len() {
        if chars[i].is_ascii_digit() {
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1
            }
            end = i;
            if dots < 2 && i < chars.len() && chars[i] == '.' {
                dots += 1;
                i += 1;
                if i == chars.len() || !chars[i].is_ascii_digit() {
                    break;
                }
            } else {
                break;
            }
        } else {
            break;
        }
    }
    if end == 0 {
        "unknown".into()
    } else {
        chars[..end].iter().collect()
    }
}

pub fn parse_rea_settings_content(content: &str) -> Value {
    let error = |enabled: bool, settings_error: bool, message: Option<&str>| {
        let mut out = Map::new();
        out.insert("enabled".into(), enabled.into());
        out.insert("settingsError".into(), settings_error.into());
        if let Some(m) = message {
            out.insert("error".into(), m.into());
        };
        Value::Object(out)
    };
    let Ok(value) = serde_json::from_str::<Value>(content) else {
        return error(
            false,
            true,
            Some("REA settings could not be read. Check the user-level Praxis settings file."),
        );
    };
    if !value.is_object() {
        return error(
            false,
            true,
            Some("REA settings could not be read. Check the user-level Praxis settings file."),
        );
    }
    match value.get("enabled") {
        None => error(false, false, None),
        Some(Value::Bool(enabled)) => error(*enabled, false, None),
        _ => error(
            false,
            true,
            Some("REA settings could not be read. Check the user-level Praxis settings file."),
        ),
    }
}
pub fn serialize_rea_settings(enabled: bool) -> String {
    format!("{{\n  \"enabled\": {}\n}}\n", enabled)
}

fn join_posix(parts: &[&str]) -> String {
    let mut out = parts[0].to_string();
    for p in &parts[1..] {
        if !out.ends_with('/') {
            out.push('/')
        };
        out.push_str(p)
    }
    out
}
fn resolve_posix(base: &str, input: &[&str]) -> String {
    let mut path = base.to_string();
    for part in input {
        if part.is_empty() {
            continue;
        };
        if part.starts_with('/') {
            path = part.to_string()
        } else {
            if !path.ends_with('/') {
                path.push('/')
            };
            path.push_str(part)
        }
    }
    let mut stack = Vec::new();
    for p in path.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            x => stack.push(x),
        }
    }
    format!("/{}", stack.join("/"))
}
pub fn rea_supervisor_candidates(input: &Value) -> Vec<String> {
    let win = input.get("platform").and_then(Value::as_str) == Some("win32");
    let bin = if win {
        "modus-rea-process-supervisor.exe"
    } else {
        "modus-rea-process-supervisor"
    };
    let resources = input.get("resourcesPath").and_then(Value::as_str);
    let mut out = Vec::new();
    if let Some(r) = resources {
        out.push(join_posix(&[r, "bin", bin]))
    }
    if input.get("isPackaged").and_then(Value::as_bool) != Some(true) {
        let cwd = input.get("cwd").and_then(Value::as_str).unwrap_or("");
        out.push(resolve_posix(cwd, &["target", "release", bin]));
        out.push(resolve_posix(cwd, &["..", "..", "target", "release", bin]));
        out.push(resolve_posix(
            input
                .get("moduleDirectory")
                .and_then(Value::as_str)
                .unwrap_or(""),
            &["../../../../../target/release", bin],
        ))
    }
    out
}
pub fn resolve_rea_supervisor_path(input: &Value, existing: &[String]) -> Result<String, String> {
    let candidates = rea_supervisor_candidates(input);
    if let Some(found) = candidates.iter().find(|c| existing.contains(c)) {
        return Ok(found.clone());
    };
    Err(format!(
        "Praxis REA process supervisor was not found. Build it with cargo build --release -p modus-rea-process-supervisor. Checked: {}",
        candidates.join(", ")
    ))
}
