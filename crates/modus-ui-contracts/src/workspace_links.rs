//! Pure search-target and workspace link parsing contracts.

fn ui_path_to_slashes(input: &str) -> String {
    input.replace('\\', "/")
}

fn ui_path_is_absolute(input: &str) -> bool {
    input.starts_with('/') || {
        let bytes = input.as_bytes();
        bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/'
    }
}

fn ui_path_is_windows(input: &str) -> bool {
    let bytes = input.as_bytes();
    (bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'/' || bytes[2] == b'\\'))
        || input.starts_with("\\\\")
        || input.contains('\\')
}

fn ui_path_root(input: &str) -> String {
    let path = ui_path_to_slashes(input);
    let bytes = path.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/' {
        return path[..3].to_string();
    }
    if path.starts_with("//") {
        let remainder = &path[2..];
        let Some(server_end) = remainder.find('/') else {
            return String::new();
        };
        if server_end == 0 {
            return String::new();
        }
        let share_start = server_end + 1;
        let share = &remainder[share_start..];
        if share.is_empty() {
            return String::new();
        }
        let share_end = share.find('/').unwrap_or(share.len());
        if share_end == 0 {
            return String::new();
        }
        let mut end = 2 + share_start + share_end;
        let has_trailing_slash = path.as_bytes().get(end) == Some(&b'/');
        if has_trailing_slash {
            end += 1;
        }
        let mut root = path[..end].to_string();
        if !has_trailing_slash {
            root.push('/');
        }
        return root;
    }
    if path.starts_with('/') {
        "/".to_string()
    } else {
        String::new()
    }
}

fn ui_path_normalize_slashes(input: &str) -> Option<String> {
    let input = ui_path_to_slashes(input);
    let root = ui_path_root(&input);
    let mut parts: Vec<&str> = Vec::new();
    let rest = if root.len() > input.len() {
        ""
    } else {
        &input[root.len()..]
    };
    for part in rest.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            if parts.pop().is_none() {
                return None;
            }
        } else {
            parts.push(part);
        }
    }
    Some(format!("{}{}", root, parts.join("/")))
}

fn ui_path_join(base: &str, rest: &str) -> String {
    if rest.is_empty() {
        base.to_string()
    } else {
        format!("{}/{}", base.trim_end_matches('/'), rest)
    }
}

/// Resolve a printed search result as a workspace root, file, or outside-workspace link.
pub fn resolve_search_result_target(
    cwd: Option<&str>,
    search_path: Option<&str>,
    result_path: &str,
) -> serde_json::Value {
    let unavailable = || serde_json::json!({ "kind": "unavailable" });
    let cwd = cwd.unwrap_or("").trim();
    let printed_input = result_path.trim();
    if cwd.is_empty() || printed_input.is_empty() {
        return unavailable();
    }
    let is_windows = ui_path_is_windows(cwd);
    let Some(root) = ui_path_normalize_slashes(cwd) else {
        return unavailable();
    };
    if !ui_path_is_absolute(&root) {
        return unavailable();
    }

    let printed = ui_path_to_slashes(printed_input);
    let full = if ui_path_is_absolute(&printed) {
        printed.clone()
    } else {
        let search = ui_path_to_slashes(search_path.unwrap_or("").trim());
        let base = if ui_path_is_absolute(&search) {
            search
        } else {
            ui_path_join(&root, &search)
        };
        ui_path_join(&base, &printed)
    };
    let normalized = ui_path_normalize_slashes(&full);
    let display = if is_windows {
        printed.replace('/', "\\")
    } else {
        printed.clone()
    };
    let Some(normalized) = normalized else {
        return serde_json::json!({ "kind": "outside", "path": display });
    };

    let root_key_source = root.trim_end_matches('/');
    let full_key_source = normalized.trim_end_matches('/');
    let (root_key, full_key) = if is_windows {
        (
            root_key_source.to_lowercase(),
            full_key_source.to_lowercase(),
        )
    } else {
        (root_key_source.to_string(), full_key_source.to_string())
    };
    let inside = full_key == root_key || full_key.starts_with(&format!("{root_key}/"));
    let path = if is_windows {
        normalized.replace('/', "\\")
    } else {
        normalized
    };
    serde_json::json!({
        "kind": if inside { "open" } else { "outside" },
        "path": path,
    })
}
/// App-owned https sentinel for workspace file links.
pub const MODUS_FILE_HREF_PREFIX: &str = "https://modus.workspace/file";

fn href_has_drive_prefix(href: &str, leading_slash: bool) -> bool {
    let bytes = href.as_bytes();
    let offset = usize::from(leading_slash);
    bytes.len() >= offset + 3
        && (!leading_slash || bytes[0] == b'/')
        && bytes[offset].is_ascii_alphabetic()
        && bytes[offset + 1] == b':'
        && (bytes[offset + 2] == b'/' || bytes[offset + 2] == b'\\')
}

/// Whether a Markdown href uses a workspace filesystem path grammar.
pub fn is_workspace_file_href(href: &str) -> bool {
    href.starts_with("file:")
        || href_has_drive_prefix(href, false)
        || href_has_drive_prefix(href, true)
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_utf8(input: &str, plus_as_space: bool) -> Option<String> {
    let bytes = input.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return None;
            }
            let high = hex_value(bytes[index + 1])?;
            let low = hex_value(bytes[index + 2])?;
            output.push((high << 4) | low);
            index += 3;
        } else if plus_as_space && bytes[index] == b'+' {
            output.push(b' ');
            index += 1;
        } else {
            output.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(output).ok()
}

pub(crate) fn encode_uri_component(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut output = String::new();
    for &byte in input.as_bytes() {
        let keep = byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            );
        if keep {
            output.push(char::from(byte));
        } else {
            output.push('%');
            output.push(char::from(HEX[(byte >> 4) as usize]));
            output.push(char::from(HEX[(byte & 0x0f) as usize]));
        }
    }
    output
}

fn strip_line_citation(path: &str) -> String {
    let bytes = path.as_bytes();
    let Some(colon) = path.rfind(':') else {
        return path.to_string();
    };
    let suffix = &path[colon + 1..];
    let valid = if let Some((start, end)) = suffix.split_once('-') {
        !start.is_empty()
            && !end.is_empty()
            && start.bytes().all(|byte| byte.is_ascii_digit())
            && end.bytes().all(|byte| byte.is_ascii_digit())
    } else {
        !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit())
    };
    if valid && colon + 1 < bytes.len() {
        path[..colon].to_string()
    } else {
        path.to_string()
    }
}

/// Normalize a model workspace link target to a filesystem path, dropping line citations.
pub fn workspace_path_from_href(href: &str) -> Option<String> {
    if !is_workspace_file_href(href) {
        return None;
    }
    let mut path = href.to_string();
    if path.starts_with("file:") {
        if path.len() >= 7 && path[..7].eq_ignore_ascii_case("file://") {
            path = path[7..].to_string();
        }
        path = percent_decode_utf8(&path, false).unwrap_or_default();
        if path.starts_with('/') {
            path = path[1..].to_string();
        }
    } else if path.starts_with('/') && href_has_drive_prefix(&path, true) {
        path = path[1..].to_string();
    }
    Some(strip_line_citation(&path))
}

/// Serialize a filesystem path as the app-owned https sentinel.
pub fn to_modus_file_href(path: &str) -> String {
    format!(
        "{MODUS_FILE_HREF_PREFIX}?path={}",
        encode_uri_component(path)
    )
}

fn query_param_decode(input: &str) -> Option<String> {
    percent_decode_utf8(input, true)
}

/// Parse the `path` query parameter from an app-owned sentinel href.
pub fn parse_modus_file_href(href: Option<&str>) -> Option<String> {
    let href = href?;
    if !href.starts_with(MODUS_FILE_HREF_PREFIX) {
        return None;
    }
    let without_fragment = href.split('#').next().unwrap_or(href);
    let query = without_fragment.split('?').nth(1)?;
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        if query_param_decode(key).as_deref() == Some("path") {
            return query_param_decode(value);
        }
    }
    None
}
