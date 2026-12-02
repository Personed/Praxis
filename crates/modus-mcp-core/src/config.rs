use crate::js_trim;
use serde_json::{Map, Value};

pub const MAX_READ_ONLY_TOOL_ALLOWLIST: usize = 100;
pub const MAX_MCP_TOOL_NAME_LENGTH: usize = 256;

pub fn interpolate_env(value: &str, env: &Map<String, Value>) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find("${env:") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 6..];
        let mut name_len = 0;
        for c in after.chars() {
            if c.is_ascii_alphanumeric() || c == '_' {
                name_len += c.len_utf8();
            } else {
                break;
            }
        }
        if name_len == 0 || !after[name_len..].starts_with('}') {
            out.push_str("${env:");
            rest = after;
            continue;
        }
        let name = &after[..name_len];
        if let Some(value) = env.get(name).and_then(Value::as_str) {
            out.push_str(value);
        }
        rest = &after[name_len + 1..];
    }
    out.push_str(rest);
    out
}

pub fn interpolate_record(
    record: &Map<String, Value>,
    env: &Map<String, Value>,
) -> Map<String, Value> {
    record
        .iter()
        .map(|(key, value)| {
            (
                key.clone(),
                value
                    .as_str()
                    .map_or(Value::Null, |v| interpolate_env(v, env).into()),
            )
        })
        .collect()
}

pub fn as_string_record(value: Option<&Value>) -> Map<String, Value> {
    value
        .and_then(Value::as_object)
        .map(|record| {
            record
                .iter()
                .filter_map(|(key, value)| value.as_str().map(|v| (key.clone(), v.into())))
                .collect()
        })
        .unwrap_or_default()
}

pub fn as_record(value: Option<&Value>) -> Option<&Map<String, Value>> {
    value.and_then(Value::as_object)
}

pub fn looks_like_server_map(record: &Map<String, Value>) -> bool {
    record.values().any(|value| {
        as_record(Some(value)).is_some_and(|server| {
            server.get("command").and_then(Value::as_str).is_some()
                || server.get("url").and_then(Value::as_str).is_some()
        })
    })
}

pub fn find_server_map(root: &Value) -> Option<&Map<String, Value>> {
    let record = as_record(Some(root))?;
    let nested_mcp = as_record(record.get("mcp"));
    as_record(nested_mcp.and_then(|mcp| mcp.get("servers")))
        .or_else(|| as_record(record.get("servers")))
        .or_else(|| as_record(record.get("mcpServers")))
        .or_else(|| as_record(record.get("mcp_servers")))
        .or(if looks_like_server_map(record) {
            Some(record)
        } else {
            None
        })
}

pub fn validate_read_only_tool_allowlist(value: Option<&Value>) -> Result<Vec<String>, String> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    let Some(items) = value.as_array() else {
        return Err("readOnlyToolAllowlist must contain at most 100 names.".into());
    };
    if items.len() > MAX_READ_ONLY_TOOL_ALLOWLIST {
        return Err("readOnlyToolAllowlist must contain at most 100 names.".into());
    }
    let mut seen = Vec::new();
    for item in items {
        let Some(name) = item.as_str() else {
            return Err(
                "readOnlyToolAllowlist names must be non-empty strings of at most 256 characters."
                    .into(),
            );
        };
        if js_trim(name).is_empty() || name.encode_utf16().count() > MAX_MCP_TOOL_NAME_LENGTH {
            return Err(
                "readOnlyToolAllowlist names must be non-empty strings of at most 256 characters."
                    .into(),
            );
        }
        if seen.contains(&name) {
            return Err("readOnlyToolAllowlist names must be unique.".into());
        }
        seen.push(name);
    }
    Ok(seen.into_iter().map(str::to_owned).collect())
}

fn error(source: &str, message: String) -> Value {
    let mut out = Map::new();
    out.insert("source".into(), source.into());
    out.insert("message".into(), message.into());
    Value::Object(out)
}

fn base_server(
    name: &str,
    source: &str,
    enabled: bool,
    allowlist: &[String],
    transport: &str,
) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("name".into(), name.into());
    out.insert("source".into(), source.into());
    out.insert("enabled".into(), enabled.into());
    out.insert(
        "readOnlyToolAllowlist".into(),
        allowlist
            .iter()
            .map(|v| Value::from(v.clone()))
            .collect::<Vec<Value>>()
            .into(),
    );
    out.insert("transport".into(), transport.into());
    out
}

pub fn parse_mcp_config(json_text: &str, source: &str, env: &Map<String, Value>) -> Value {
    let parsed: Value = match serde_json::from_str(json_text) {
        Ok(value) => value,
        Err(parse_error) => {
            return serde_json::json!({"servers":[],"errors":[error(source,parse_error.to_string())]});
        }
    };
    let Some(server_map) = find_server_map(&parsed) else {
        return serde_json::json!({"servers":[],"errors":[error(source,"Missing \"mcpServers\", \"servers\" or \"mcp.servers\" object.".into())]});
    };
    let mut servers = Vec::new();
    let mut errors = Vec::new();
    for (name, raw) in server_map {
        let Some(entry) = as_record(Some(raw)) else {
            errors.push(error(
                source,
                format!("Server \"{name}\" must be an object."),
            ));
            continue;
        };
        let enabled = entry.get("disabled") != Some(&Value::Bool(true))
            && entry.get("enabled") != Some(&Value::Bool(false));
        let allowlist = match validate_read_only_tool_allowlist(entry.get("readOnlyToolAllowlist"))
        {
            Ok(value) => value,
            Err(message) => {
                errors.push(error(source, format!("Server \"{name}\": {message}")));
                continue;
            }
        };
        if let Some(url) = entry
            .get("url")
            .and_then(Value::as_str)
            .filter(|v| !js_trim(v).is_empty())
        {
            let mut server = base_server(name, source, enabled, &allowlist, "http");
            server.insert("url".into(), interpolate_env(js_trim(url), env).into());
            server.insert(
                "headers".into(),
                interpolate_record(&as_string_record(entry.get("headers")), env).into(),
            );
            servers.push(Value::Object(server));
            continue;
        }
        if let Some(command) = entry
            .get("command")
            .and_then(Value::as_str)
            .filter(|v| !js_trim(v).is_empty())
        {
            let mut server = base_server(name, source, enabled, &allowlist, "stdio");
            server.insert(
                "command".into(),
                interpolate_env(js_trim(command), env).into(),
            );
            let args: Vec<Value> = entry
                .get("args")
                .and_then(Value::as_array)
                .map(|args| {
                    args.iter()
                        .filter_map(Value::as_str)
                        .map(|arg| interpolate_env(arg, env).into())
                        .collect()
                })
                .unwrap_or_default();
            server.insert("args".into(), args.into());
            server.insert(
                "env".into(),
                interpolate_record(&as_string_record(entry.get("env")), env).into(),
            );
            if let Some(cwd) = entry.get("cwd").and_then(Value::as_str) {
                server.insert("cwd".into(), interpolate_env(cwd, env).into());
            }
            servers.push(Value::Object(server));
            continue;
        }
        errors.push(error(
            source,
            format!("Server \"{name}\" needs a \"command\" or a \"url\"."),
        ));
    }
    let mut out = Map::new();
    out.insert("servers".into(), servers.into());
    out.insert("errors".into(), errors.into());
    Value::Object(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NodePathPlatform {
    Posix,
    Win32,
}

fn normalize_posix_joined(joined: &str) -> String {
    let absolute = joined.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in joined.split('/') {
        match part {
            "" | "." => {}
            ".." if !parts.is_empty() && parts.last() != Some(&"..") => {
                parts.pop();
            }
            ".." if absolute => {}
            _ => parts.push(part),
        }
    }
    let body = parts.join("/");
    if absolute {
        if body.is_empty() {
            "/".to_string()
        } else {
            format!("/{body}")
        }
    } else if body.is_empty() {
        ".".to_string()
    } else {
        body
    }
}

fn normalize_win32_joined(joined: &str) -> String {
    let joined = joined.replace('/', "\\");
    let (root, rest) = if joined.len() >= 2
        && joined.as_bytes()[0].is_ascii_alphabetic()
        && joined.as_bytes()[1] == b':'
    {
        let drive = &joined[..2];
        if joined.as_bytes().get(2) == Some(&b'\\') {
            (format!("{drive}\\"), &joined[3..])
        } else {
            (drive.to_string(), &joined[2..])
        }
    } else if joined.starts_with("\\\\") {
        let mut pieces = joined[2..].splitn(3, '\\');
        let server = pieces.next().unwrap_or("");
        let share = pieces.next().unwrap_or("");
        if !server.is_empty() && !share.is_empty() {
            let consumed = 2 + server.len() + 1 + share.len();
            let suffix = joined[consumed..].strip_prefix('\\').unwrap_or("");
            (format!("\\\\{server}\\{share}\\"), suffix)
        } else {
            ("\\".to_string(), joined.trim_start_matches('\\'))
        }
    } else if joined.starts_with('\\') {
        ("\\".to_string(), joined.trim_start_matches('\\'))
    } else {
        (String::new(), joined.as_str())
    };
    let rooted = root.ends_with('\\');
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        match part {
            "" | "." => {}
            ".." if !parts.is_empty() && parts.last() != Some(&"..") => {
                parts.pop();
            }
            ".." if rooted => {}
            _ => parts.push(part),
        }
    }
    let body = parts.join("\\");
    if !root.is_empty() {
        if body.is_empty() {
            root
        } else {
            format!("{root}{body}")
        }
    } else if body.is_empty() {
        ".".to_string()
    } else {
        body
    }
}

/// JavaScript `path.join` for an explicitly supplied platform. Inputs are
/// expected to be host path strings; no platform detection heuristic is used.
pub fn node_join(platform: NodePathPlatform, parts: &[&str]) -> String {
    let separator = match platform {
        NodePathPlatform::Posix => "/",
        NodePathPlatform::Win32 => "\\",
    };
    let nonempty: Vec<_> = parts
        .iter()
        .filter(|part| !part.is_empty())
        .copied()
        .collect();
    if nonempty.is_empty() {
        return ".".to_string();
    }
    let joined = nonempty.join(separator);
    match platform {
        NodePathPlatform::Posix => normalize_posix_joined(&joined),
        NodePathPlatform::Win32 => normalize_win32_joined(&joined),
    }
}

fn host_platform() -> NodePathPlatform {
    if cfg!(windows) {
        NodePathPlatform::Win32
    } else {
        NodePathPlatform::Posix
    }
}

pub fn join_posix(parts: &[&str]) -> String {
    node_join(NodePathPlatform::Posix, parts)
}

pub fn user_mcp_config_path_for(platform: NodePathPlatform, home: &str) -> String {
    node_join(platform, &[home, ".modus", "mcp.json"])
}

pub fn mcp_config_paths_for(platform: NodePathPlatform, cwd: &str, home: &str) -> Vec<String> {
    vec![
        user_mcp_config_path_for(platform, home),
        node_join(platform, &[cwd, ".modus", "mcp.json"]),
    ]
}

pub fn default_mcp_config_path_for(platform: NodePathPlatform, cwd: &str) -> String {
    node_join(platform, &[cwd, ".modus", "mcp.json"])
}

pub fn user_mcp_config_path(home: &str) -> String {
    user_mcp_config_path_for(host_platform(), home)
}

pub fn mcp_config_paths(cwd: &str, home: &str) -> Vec<String> {
    mcp_config_paths_for(host_platform(), cwd, home)
}

pub fn default_mcp_config_path(cwd: &str) -> String {
    default_mcp_config_path_for(host_platform(), cwd)
}

pub fn load_mcp_config_files(files: &[Value], env: &Map<String, Value>) -> Value {
    let mut by_name: Map<String, Value> = Map::new();
    let mut errors = Vec::new();
    for file in files {
        if file.get("exists").and_then(Value::as_bool) != Some(true) {
            continue;
        }
        let path = file.get("path").and_then(Value::as_str).unwrap_or("");
        let Some(text) = file.get("text").and_then(Value::as_str) else {
            errors.push(error(
                path,
                file.get("readError")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
            ));
            continue;
        };
        let result = parse_mcp_config(text, path, env);
        errors.extend(result["errors"].as_array().cloned().unwrap_or_default());
        for server in result["servers"].as_array().cloned().unwrap_or_default() {
            if let Some(name) = server.get("name").and_then(Value::as_str) {
                by_name.insert(name.into(), server);
            }
        }
    }
    let mut out = Map::new();
    out.insert(
        "servers".into(),
        by_name.into_values().collect::<Vec<_>>().into(),
    );
    out.insert("errors".into(), errors.into());
    Value::Object(out)
}
