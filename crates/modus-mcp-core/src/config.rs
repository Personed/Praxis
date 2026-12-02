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

fn is_win_sep(byte: u8) -> bool {
    byte == b'/' || byte == b'\\'
}

fn normalize_string(path: &str, allow_above_root: bool, separator: char, windows: bool) -> String {
    let input: Vec<u16> = path.encode_utf16().collect();
    let sep_code = separator as u16;
    let is_sep = |code: u16| {
        if windows {
            code == b'/' as u16 || code == b'\\' as u16
        } else {
            code == b'/' as u16
        }
    };
    let mut res: Vec<u16> = Vec::new();
    let mut last_segment_length = 0usize;
    let mut last_slash: isize = -1;
    let mut dots = 0i32;
    let mut i = 0usize;
    while i <= input.len() {
        let code = if i < input.len() {
            input[i]
        } else if i > 0 && is_sep(input[i - 1]) {
            break;
        } else {
            b'/' as u16
        };
        if is_sep(code) {
            if last_slash == i as isize - 1 || dots == 1 {
                // NOOP
            } else if dots == 2 {
                if res.len() < 2
                    || last_segment_length != 2
                    || res.get(res.len() - 1) != Some(&(b'.' as u16))
                    || res.get(res.len() - 2) != Some(&(b'.' as u16))
                {
                    if res.len() > 2 {
                        let last_slash_index =
                            res.len() as isize - last_segment_length as isize - 1;
                        if last_slash_index == -1 {
                            res.clear();
                            last_segment_length = 0;
                        } else {
                            res.truncate(last_slash_index as usize);
                            let previous_slash = res
                                .iter()
                                .rposition(|unit| *unit == sep_code)
                                .map(|index| index as isize)
                                .unwrap_or(-1);
                            last_segment_length =
                                (res.len() as isize - 1 - previous_slash) as usize;
                        }
                        last_slash = i as isize;
                        dots = 0;
                        i += 1;
                        continue;
                    } else if !res.is_empty() {
                        res.clear();
                        last_segment_length = 0;
                        last_slash = i as isize;
                        dots = 0;
                        i += 1;
                        continue;
                    }
                }
                if allow_above_root {
                    if !res.is_empty() {
                        res.push(sep_code);
                    }
                    res.extend([b'.' as u16, b'.' as u16]);
                    last_segment_length = 2;
                }
            } else {
                if !res.is_empty() {
                    res.push(sep_code);
                }
                res.extend_from_slice(&input[(last_slash + 1) as usize..i]);
                last_segment_length = i - (last_slash + 1) as usize;
            }
            last_slash = i as isize;
            dots = 0;
        } else if code == b'.' as u16 && dots != -1 {
            dots += 1;
        } else {
            dots = -1;
        }
        i += 1;
    }
    String::from_utf16(&res).unwrap_or_default()
}

fn normalize_posix_path(path: &str) -> String {
    if path.is_empty() {
        return ".".to_string();
    }
    let is_absolute = path.starts_with('/');
    let trailing = path.ends_with('/');
    let mut normalized = normalize_string(path, !is_absolute, '/', false);
    if normalized.is_empty() {
        if is_absolute {
            return "/".to_string();
        }
        return if trailing { "./" } else { "." }.to_string();
    }
    if trailing {
        normalized.push('/');
    }
    if is_absolute {
        format!("/{normalized}")
    } else {
        normalized
    }
}

fn is_device_root(byte: u8) -> bool {
    byte.is_ascii_alphabetic()
}

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "COM¹", "COM²",
    "COM³", "LPT¹", "LPT²", "LPT³",
];

fn is_windows_reserved_prefix(prefix: &str) -> bool {
    WINDOWS_RESERVED_NAMES.contains(&prefix.to_uppercase().as_str())
}

fn is_windows_reserved_name(path: &str, colon_index: usize) -> bool {
    is_windows_reserved_prefix(&path[..colon_index])
}

fn is_windows_reserved_name_without_colon(path: &str) -> bool {
    let units: Vec<u16> = path.encode_utf16().collect();
    if units.len() <= 1 {
        return false;
    }
    String::from_utf16(&units[..units.len() - 1])
        .ok()
        .is_some_and(|prefix| is_windows_reserved_prefix(&prefix))
}

fn normalize_win32_path(path: &str) -> String {
    let len = path.len();
    if len == 0 {
        return ".".to_string();
    }
    let bytes = path.as_bytes();
    let mut root_end = 0usize;
    let mut device: Option<String> = None;
    let mut is_absolute = false;
    let code = bytes[0];
    if len == 1 {
        return if code == b'/' {
            "\\".into()
        } else {
            path.into()
        };
    }
    if is_win_sep(code) {
        is_absolute = true;
        if bytes.get(1).is_some_and(|b| is_win_sep(*b)) {
            let mut j = 2usize;
            let mut last = j;
            while j < len && !is_win_sep(bytes[j]) {
                j += 1;
            }
            if j < len && j != last {
                let first_part = &path[last..j];
                last = j;
                while j < len && is_win_sep(bytes[j]) {
                    j += 1;
                }
                if j < len && j != last {
                    last = j;
                    while j < len && !is_win_sep(bytes[j]) {
                        j += 1;
                    }
                    if j == len || j != last {
                        if first_part == "." || first_part == "?" {
                            device = Some(format!("\\\\{first_part}"));
                            root_end = 4;
                            if let Some(colon_index) = path.find(':') {
                                if colon_index >= 4 {
                                    let possible = &path[4..=colon_index];
                                    if is_windows_reserved_name(
                                        possible,
                                        possible.len().saturating_sub(1),
                                    ) {
                                        device = Some(format!("\\\\?\\{possible}"));
                                        root_end = 4 + possible.len();
                                    }
                                }
                            }
                        } else if j == len {
                            return format!("\\\\{first_part}\\{}\\", &path[last..]);
                        } else {
                            device = Some(format!("\\\\{first_part}\\{}", &path[last..j]));
                            root_end = j;
                        }
                    }
                }
            }
        } else {
            root_end = 1;
        }
    } else if let Some(colon_index) = path.find(':') {
        if colon_index > 0 {
            if is_device_root(code) && colon_index == 1 {
                device = Some(path[..2].into());
                root_end = 2;
                if len > 2 && is_win_sep(bytes[2]) {
                    is_absolute = true;
                    root_end = 3;
                }
            } else if is_windows_reserved_name(path, colon_index) {
                device = Some(path[..=colon_index].into());
                root_end = colon_index + 1;
            }
        }
    }

    let mut tail = if root_end < len {
        normalize_string(&path[root_end..], !is_absolute, '\\', true)
    } else {
        String::new()
    };
    if tail.is_empty() && !is_absolute {
        tail = ".".into();
    }
    if !tail.is_empty() && bytes.get(len - 1).is_some_and(|b| is_win_sep(*b)) {
        tail.push('\\');
    }
    if !is_absolute && device.is_none() && path.contains(':') {
        let tail_bytes = tail.as_bytes();
        if tail.len() >= 2 && is_device_root(tail_bytes[0]) && tail_bytes[1] == b':' {
            return format!(".\\{tail}");
        }
        let mut index = path.find(':');
        while let Some(i) = index {
            if i == len - 1 || bytes.get(i + 1).is_some_and(|b| is_win_sep(*b)) {
                return format!(".\\{tail}");
            }
            index = path[i + 1..].find(':').map(|next| i + 1 + next);
        }
    }
    let reserved_end = match path.find(':') {
        Some(colon_index) => is_windows_reserved_name(path, colon_index),
        None => is_windows_reserved_name_without_colon(path),
    };
    if reserved_end {
        return format!(".\\{}{}", device.unwrap_or_default(), tail);
    }
    match device {
        None => {
            if is_absolute {
                format!("\\{tail}")
            } else {
                tail
            }
        }
        Some(device) => {
            if is_absolute {
                format!("{device}\\{tail}")
            } else {
                format!("{device}{tail}")
            }
        }
    }
}

/// JavaScript `path.join` for an explicitly supplied platform. Inputs are
/// expected to be host path strings; no platform detection heuristic is used.
pub fn node_join(platform: NodePathPlatform, parts: &[&str]) -> String {
    let nonempty: Vec<_> = parts
        .iter()
        .filter(|part| !part.is_empty())
        .copied()
        .collect();
    if nonempty.is_empty() {
        return ".".to_string();
    }
    if platform == NodePathPlatform::Posix {
        return normalize_posix_path(&nonempty.join("/"));
    }

    let first = nonempty[0];
    let mut joined = nonempty.join("\\");
    let bytes = joined.as_bytes();
    let first_bytes = first.as_bytes();
    let mut needs_replace = true;
    let mut slash_count = 0usize;
    if first_bytes.first().is_some_and(|b| is_win_sep(*b)) {
        slash_count += 1;
        if first.len() > 1 && is_win_sep(first_bytes[1]) {
            slash_count += 1;
            if first.len() > 2 {
                if is_win_sep(first_bytes[2]) {
                    slash_count += 1;
                } else {
                    needs_replace = false;
                }
            }
        }
    }
    if needs_replace {
        while slash_count < joined.len() && is_win_sep(bytes[slash_count]) {
            slash_count += 1;
        }
        if slash_count >= 2 {
            joined = format!("\\{}", &joined[slash_count..]);
        }
    }

    // Reserved device names bypass normalization in Node's join implementation.
    let mut parts_seen: Vec<&str> = Vec::new();
    let mut start = 0usize;
    let bytes = joined.as_bytes();
    let mut i = 0usize;
    while i < joined.len() {
        if bytes[i] == b'\\' {
            if start < i {
                parts_seen.push(&joined[start..i]);
            }
            while i + 1 < joined.len() && bytes[i + 1] == b'\\' {
                i += 1;
            }
            start = i + 1;
        }
        i += 1;
    }
    if start < joined.len() {
        parts_seen.push(&joined[start..]);
    }
    if parts_seen.iter().any(|part| {
        part.find(':')
            .is_some_and(|colon| is_windows_reserved_name(part, colon))
    }) {
        return joined.replace('/', "\\");
    }
    normalize_win32_path(&joined)
}

fn win32_root(path: &str) -> (usize, String, bool) {
    let bytes = path.as_bytes();
    let len = bytes.len();
    let mut root_end = 0usize;
    let mut device = String::new();
    let mut is_absolute = false;
    if len == 1 {
        if is_win_sep(bytes[0]) {
            return (1, device, true);
        }
        return (0, device, false);
    }
    if len > 1 && is_win_sep(bytes[0]) {
        is_absolute = true;
        if is_win_sep(bytes[1]) {
            let mut j = 2usize;
            let mut last = j;
            while j < len && !is_win_sep(bytes[j]) {
                j += 1;
            }
            if j < len && j != last {
                let first_part = &path[last..j];
                last = j;
                while j < len && is_win_sep(bytes[j]) {
                    j += 1;
                }
                if j < len && j != last {
                    last = j;
                    while j < len && !is_win_sep(bytes[j]) {
                        j += 1;
                    }
                    if j == len || j != last {
                        if first_part != "." && first_part != "?" {
                            device = format!("\\\\{first_part}\\{}", &path[last..j]);
                            root_end = j;
                        } else {
                            device = format!("\\\\{first_part}");
                            root_end = 4;
                        }
                    }
                }
            }
        } else {
            root_end = 1;
        }
    } else if len > 1 && is_device_root(bytes[0]) && bytes[1] == b':' {
        device = path[..2].into();
        root_end = 2;
        if len > 2 && is_win_sep(bytes[2]) {
            is_absolute = true;
            root_end = 3;
        }
    }
    (root_end, device, is_absolute)
}

fn resolve_posix_path(cwd: &str, parts: &[&str]) -> String {
    if (parts.is_empty() || (parts.len() == 1 && (parts[0].is_empty() || parts[0] == ".")))
        && cwd.starts_with('/')
    {
        return cwd.to_string();
    }
    let mut resolved = String::new();
    let mut absolute = false;
    for path in parts.iter().rev() {
        if path.is_empty() {
            continue;
        }
        resolved = format!("{path}/{resolved}");
        absolute = path.starts_with('/');
        if absolute {
            break;
        }
    }
    if !absolute {
        resolved = format!("{cwd}/{resolved}");
        absolute = cwd.starts_with('/');
    }
    let normalized = normalize_string(&resolved, !absolute, '/', false);
    if absolute {
        format!("/{normalized}")
    } else if normalized.is_empty() {
        ".".into()
    } else {
        normalized
    }
}

fn resolve_win32_path(cwd: &str, drive_cwds: &Map<String, Value>, parts: &[&str]) -> String {
    let mut resolved_device = String::new();
    let mut resolved_tail = String::new();
    let mut resolved_absolute = false;
    let mut index = parts.len() as isize - 1;
    while index >= -1 {
        let path_owned;
        let path = if index >= 0 {
            let path = parts[index as usize];
            if path.is_empty() {
                index -= 1;
                continue;
            }
            path
        } else if resolved_device.is_empty() {
            if (parts.is_empty() || (parts.len() == 1 && (parts[0].is_empty() || parts[0] == ".")))
                && cwd.as_bytes().first().is_some_and(|b| is_win_sep(*b))
            {
                return cwd.replace('/', "\\");
            }
            cwd
        } else {
            let key = format!("={resolved_device}");
            let drive_cwd = drive_cwds
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(&key))
                .and_then(|(_, value)| value.as_str());
            let candidate = drive_cwd.unwrap_or(cwd);
            let bytes = candidate.as_bytes();
            path_owned = if bytes.len() >= 3
                && candidate[..2].to_lowercase() != resolved_device.to_lowercase()
                && bytes[2] == b'\\'
            {
                format!("{resolved_device}\\")
            } else {
                candidate.to_string()
            };
            path_owned.as_str()
        };
        let bytes = path.as_bytes();
        if bytes.is_empty() {
            index -= 1;
            continue;
        }
        let (root_end, device, is_absolute) = win32_root(path);
        if !device.is_empty() {
            if !resolved_device.is_empty() {
                if device.to_lowercase() != resolved_device.to_lowercase() {
                    index -= 1;
                    continue;
                }
            } else {
                resolved_device = device;
            }
        }
        if resolved_absolute {
            if !resolved_device.is_empty() {
                break;
            }
        } else {
            resolved_tail = format!("{}\\{resolved_tail}", &path[root_end..]);
            resolved_absolute = is_absolute;
            if is_absolute && !resolved_device.is_empty() {
                break;
            }
        }
        index -= 1;
    }
    let normalized_tail = normalize_string(&resolved_tail, !resolved_absolute, '\\', true);
    let output = if resolved_absolute {
        format!("{resolved_device}\\{normalized_tail}")
    } else {
        format!("{resolved_device}{normalized_tail}")
    };
    if output.is_empty() {
        ".".into()
    } else {
        output
    }
}

/// JavaScript `path.resolve` with explicit platform, cwd, and drive-specific cwd state.
///
/// `cwd` must be a valid canonical `process.cwd()` value for the selected host
/// platform. Lexically arbitrary cwd values are outside this contract; in
/// particular, Node has one host-dependent fast path for a separator-rooted cwd.
/// Drive-specific cwd entries mirror Node's source-level Windows model but are
/// not observable through `process.env` in native Node, so they are a pure
/// source-derived model rather than a native differential surface.
pub fn node_resolve(
    platform: NodePathPlatform,
    cwd: &str,
    drive_cwds: &Map<String, Value>,
    parts: &[&str],
) -> String {
    if platform == NodePathPlatform::Posix {
        resolve_posix_path(cwd, parts)
    } else {
        resolve_win32_path(cwd, drive_cwds, parts)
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
