//! Pure QA evidence path normalization and changed-path coverage.

use crate::js::trim;

fn normalized(value: &str) -> String {
    trim(value)
        .to_lowercase()
        .replace('\\', "/")
        .strip_prefix("./")
        .map_or_else(
            || trim(value).to_lowercase().replace('\\', "/"),
            str::to_owned,
        )
}

pub fn safe_path(path: &str) -> Option<String> {
    let cleaned = trim(path).replace('\\', "/");
    let cleaned = cleaned.strip_prefix("./").unwrap_or(&cleaned).to_owned();
    if cleaned.is_empty() || cleaned.encode_utf16().count() > 240 || cleaned.contains('\0') {
        return None;
    }
    Some(cleaned)
}

/// Sanitizes, dedupes in first-insertion order, and caps evidence paths.
pub fn evidence_paths(event_paths: Option<&[String]>) -> Option<Vec<String>> {
    let event_paths = event_paths?;
    let mut output = Vec::new();
    for path in event_paths.iter().filter_map(|path| safe_path(path)) {
        if !output.contains(&path) {
            output.push(path);
        }
        if output.len() >= 20 {
            break;
        }
    }
    Some(output)
}

/// Whether check evidence covers every changed path exactly or by directory scope.
pub fn covers_changed_paths(
    event_paths: Option<&[String]>,
    changed_paths: &[String],
    full_project: Option<bool>,
) -> bool {
    if changed_paths.is_empty() {
        return true;
    }
    let Some(event_paths) = event_paths else {
        return full_project == Some(true);
    };
    let checked = event_paths
        .iter()
        .map(|path| normalized(path))
        .collect::<Vec<_>>();
    changed_paths.iter().all(|path| {
        let changed = normalized(path);
        checked
            .iter()
            .any(|scope| changed == *scope || changed.starts_with(&format!("{scope}/")))
    })
}
