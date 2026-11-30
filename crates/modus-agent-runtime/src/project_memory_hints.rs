//! Pure Project Memory context hint extraction.

use serde_json::Value;

const MAX_PROJECT_MEMORY_CONTEXT_HINTS: usize = 32;

fn normalize_posix(path: &str) -> String {
    let absolute = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.last().is_some_and(|last| *last != "..") {
                    parts.pop();
                } else if !absolute {
                    parts.push(part);
                }
            }
            _ => parts.push(part),
        }
    }
    let joined = parts.join("/");
    match (absolute, joined.is_empty()) {
        (true, true) => "/".to_owned(),
        (true, false) => format!("/{joined}"),
        (false, true) => ".".to_owned(),
        (false, false) => joined,
    }
}

fn posix_resolve(process_cwd: &str, paths: &[&str]) -> String {
    let mut resolved = String::new();
    for path in paths.iter().rev() {
        if resolved.is_empty() {
            resolved = (*path).to_owned();
        } else {
            resolved = format!("{path}/{resolved}");
        }
        if path.starts_with('/') {
            break;
        }
    }
    if !resolved.starts_with('/') {
        resolved = if resolved.is_empty() {
            process_cwd.to_owned()
        } else {
            format!("{process_cwd}/{resolved}")
        };
    }
    normalize_posix(&resolved)
}

fn posix_relative(from: &str, to: &str, process_cwd: &str) -> String {
    let from = posix_resolve(process_cwd, &[from]);
    let to = posix_resolve(process_cwd, &[to]);
    if from == to {
        return String::new();
    }
    let from_parts = from
        .split('/')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    let to_parts = to
        .split('/')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    let mut common = 0;
    while common < from_parts.len()
        && common < to_parts.len()
        && from_parts[common] == to_parts[common]
    {
        common += 1;
    }
    let mut output = vec![".."; from_parts.len() - common];
    output.extend(&to_parts[common..]);
    output.join("/")
}

fn is_drive_abs(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\')
}

fn is_unc(path: &str) -> bool {
    path.starts_with("\\\\")
        || path.starts_with("//")
        || path.starts_with("\\/")
        || path.starts_with("/\\")
}

fn win32_is_absolute(path: &str) -> bool {
    is_drive_abs(path) || is_unc(path) || path.starts_with('/') || path.starts_with('\\')
}

fn drive_letter(path: &str) -> Option<char> {
    let bytes = path.as_bytes();
    (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
        .then(|| bytes[0] as char)
}

fn normalized_separators(path: &str) -> String {
    path.replace('/', "\\")
}

fn unc_root_len(path: &str) -> Option<usize> {
    if !is_unc(path) {
        return None;
    }
    let normalized = normalized_separators(path);
    let parts = normalized
        .trim_start_matches('\\')
        .split('\\')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    if parts.len() < 2 {
        return Some(normalized.len());
    }
    let root = format!("\\\\{}\\{}", parts[0], parts[1]);
    Some(root.len())
}

fn normalize_win32(path: &str) -> String {
    let normalized = normalized_separators(path);
    let (root, remainder, root_len) = if let Some(root_len) = unc_root_len(&normalized) {
        let root = normalized[..root_len.min(normalized.len())].to_owned();
        (
            root.clone(),
            normalized[root_len.min(normalized.len())..].to_owned(),
            root.len(),
        )
    } else if is_drive_abs(&normalized) {
        (normalized[..3].to_owned(), normalized[3..].to_owned(), 3)
    } else if let Some(stripped) = normalized.strip_prefix('\\') {
        ("\\".to_owned(), stripped.to_owned(), 1)
    } else if drive_letter(&normalized).is_some() {
        (normalized[..2].to_owned(), normalized[2..].to_owned(), 2)
    } else {
        (String::new(), normalized.clone(), 0)
    };
    let rooted = root_len > 0 && (root.ends_with('\\') || is_unc(&root));
    let mut parts: Vec<&str> = Vec::new();
    for part in remainder.split('\\') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.last().is_some_and(|last| *last != "..") {
                    parts.pop();
                } else if !rooted {
                    parts.push(part);
                }
            }
            _ => parts.push(part),
        }
    }
    let joined = parts.join("\\");
    if root.is_empty() {
        if joined.is_empty() {
            ".".to_owned()
        } else {
            joined
        }
    } else if joined.is_empty() {
        root.trim_end_matches('\\').to_owned() + if root == "\\" { "\\" } else { "" }
    } else if root.ends_with('\\') {
        format!("{root}{joined}")
    } else {
        format!("{root}\\{joined}")
    }
}

fn device_root(path: &str) -> String {
    let normalized = normalize_win32(path);
    if is_unc(&normalized) {
        let len = unc_root_len(&normalized).unwrap_or(normalized.len());
        normalized[..len.min(normalized.len())].to_owned()
    } else if let Some(drive) = drive_letter(&normalized) {
        format!("{drive}:")
    } else {
        String::new()
    }
}

fn join_win32(base: &str, tail: &str) -> String {
    if tail.is_empty() {
        normalize_win32(base)
    } else {
        normalize_win32(&format!("{}\\{}", base.trim_end_matches('\\'), tail))
    }
}

fn replace_win32_drive(path: &str, drive: char) -> String {
    let normalized = normalize_win32(path);
    if drive_letter(&normalized).is_some() {
        format!("{drive}:{}", &normalized[2..])
    } else {
        format!("{drive}:\\{normalized}")
    }
}

fn win32_resolve(process_cwd: &str, paths: &[&str]) -> String {
    let tail = paths.last().copied().unwrap_or_default();
    let normalized_tail = normalized_separators(tail);
    if is_drive_abs(&normalized_tail) || is_unc(&normalized_tail) {
        return normalize_win32(&normalized_tail);
    }
    let rooted = tail.starts_with('/') || tail.starts_with('\\');
    let tail_drive = drive_letter(&normalized_tail).filter(|_| !is_drive_abs(&normalized_tail));
    let base = paths[..paths.len().saturating_sub(1)]
        .iter()
        .rev()
        .copied()
        .find(|path| {
            let normalized = normalized_separators(path);
            is_drive_abs(&normalized) || is_unc(&normalized)
        })
        .unwrap_or(process_cwd);
    if rooted {
        let device = device_root(base);
        return normalize_win32(&format!("{device}{normalized_tail}"));
    }
    if let Some(drive) = tail_drive {
        let base = if drive_letter(base)
            .is_some_and(|base_drive| base_drive.eq_ignore_ascii_case(&drive))
        {
            normalize_win32(base)
        } else {
            replace_win32_drive(process_cwd, drive)
        };
        return join_win32(&base, &normalized_tail[2..]);
    }
    join_win32(base, tail)
}

fn win32_parts(path: &str) -> (String, Vec<String>) {
    let normalized = normalize_win32(path);
    let root = device_root(&normalized);
    let rest = if is_unc(&normalized) {
        let len = unc_root_len(&normalized).unwrap_or(0);
        normalized[len.min(normalized.len())..].to_owned()
    } else if !root.is_empty() {
        normalized[root.len()..].trim_start_matches('\\').to_owned()
    } else {
        normalized.trim_start_matches('\\').to_owned()
    };
    (
        if is_unc(&normalized) {
            normalized[..unc_root_len(&normalized).unwrap_or(0)].to_owned()
        } else {
            root
        },
        rest.split('\\')
            .filter(|part| !part.is_empty())
            .map(str::to_owned)
            .collect(),
    )
}

fn win32_relative(from: &str, to: &str, process_cwd: &str) -> String {
    let from = win32_resolve(process_cwd, &[from]);
    let to = win32_resolve(process_cwd, &[to]);
    if from.eq_ignore_ascii_case(&to) {
        return String::new();
    }
    let (from_root, from_parts) = win32_parts(&from);
    let (to_root, to_parts) = win32_parts(&to);
    if !from_root.eq_ignore_ascii_case(&to_root) {
        return to;
    }
    let mut common = 0;
    while common < from_parts.len()
        && common < to_parts.len()
        && from_parts[common].eq_ignore_ascii_case(&to_parts[common])
    {
        common += 1;
    }
    let mut output = vec!["..".to_owned(); from_parts.len() - common];
    output.extend(to_parts[common..].iter().cloned());
    output.join("\\")
}

fn string_property<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

/// Extracts Project Memory path/symbol hints using explicit `node:path` host
/// semantics. `platform` is `"posix"` or `"win32"`; `process_cwd` models the
/// host process current directory used by single-argument `path.resolve` and
/// `path.relative` normalization.
pub fn project_memory_hints_for_platform(
    items: Option<&[Value]>,
    cwd: &str,
    platform: &str,
    process_cwd: &str,
) -> Value {
    let mut paths = Vec::<String>::new();
    let mut symbols = Vec::<String>::new();
    let mut add_path = |candidate: Option<&str>| {
        let Some(candidate) = candidate.filter(|candidate| !candidate.is_empty()) else {
            return;
        };
        if paths.len() >= MAX_PROJECT_MEMORY_CONTEXT_HINTS {
            return;
        }
        let absolute = if platform == "win32" {
            if win32_is_absolute(candidate) {
                win32_resolve(process_cwd, &[candidate])
            } else {
                win32_resolve(process_cwd, &[cwd, candidate])
            }
        } else if candidate.starts_with('/') || win32_is_absolute(candidate) {
            posix_resolve(process_cwd, &[candidate])
        } else {
            posix_resolve(process_cwd, &[cwd, candidate])
        };
        let relative_path = if platform == "win32" {
            win32_relative(cwd, &absolute, process_cwd)
        } else {
            posix_relative(cwd, &absolute, process_cwd)
        };
        let separator = if platform == "win32" { '\\' } else { '/' };
        if relative_path.is_empty()
            || relative_path == ".."
            || relative_path.starts_with(&format!("..{separator}"))
        {
            return;
        }
        let normalized = relative_path.replace(separator, "/");
        if !paths.contains(&normalized) {
            paths.push(normalized);
        }
    };
    for item in items.into_iter().flatten() {
        match item.get("type").and_then(Value::as_str) {
            Some("file" | "folder" | "excerpt") => add_path(string_property(item, "path")),
            Some("design-element") => {
                let element = item.get("element").unwrap_or(&Value::Null);
                add_path(
                    element
                        .get("source")
                        .and_then(|source| source.get("file"))
                        .and_then(Value::as_str),
                );
                if let Some(component) = element.get("componentName").and_then(Value::as_str)
                    && !component.is_empty()
                    && symbols.len() < MAX_PROJECT_MEMORY_CONTEXT_HINTS
                    && !symbols.iter().any(|existing| existing == component)
                {
                    symbols.push(component.to_owned());
                }
            }
            _ => {}
        }
    }
    serde_json::json!({ "paths": paths, "symbols": symbols })
}
