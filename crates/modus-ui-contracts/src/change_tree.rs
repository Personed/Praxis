//! Pure change-scope, badge, path, and tree projection contracts for the diff panel.
//!
//! These functions are the Rust mirror of `features/diff/changeScopes.ts` and
//! `features/diff/fileTree.ts`. They intentionally operate on `serde_json::Value`
//! because the renderer contract is structural and shared through versioned
//! fixtures rather than a Rust-only type hierarchy.

pub const CHANGE_SCOPES: [&str; 6] = [
    "unstaged",
    "staged",
    "commit",
    "branch",
    "last-turn",
    "all-commits",
];

pub fn change_scope_meta(scope: &str) -> serde_json::Value {
    let (label, noun) = match scope {
        "unstaged" => ("Unstaged", "Unstaged"),
        "staged" => ("Staged", "Staged"),
        "commit" => ("Commit", "Commit"),
        "branch" => ("Branch", "Branch"),
        "last-turn" => ("Last Turn", "Last Turn"),
        "all-commits" => ("All commits", "Commit"),
        _ => return serde_json::Value::Null,
    };
    serde_json::json!({ "label": label, "noun": noun })
}

pub fn is_change_scope(value: &str) -> bool {
    matches!(
        value,
        "unstaged" | "staged" | "commit" | "branch" | "last-turn" | "all-commits"
    )
}

pub fn change_badge(change: &serde_json::Value) -> &'static str {
    if change
        .get("untracked")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
    {
        return "new";
    }
    let code = change
        .get("status")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .replace(char::is_whitespace, "");
    for (letter, badge) in [
        ("A", "new"),
        ("D", "deleted"),
        ("R", "renamed"),
        ("C", "copied"),
    ] {
        if code.contains(letter) {
            return badge;
        }
    }
    "modified"
}

pub fn split_change_path(path: &str) -> serde_json::Value {
    let normalized = path.replace('\\', "/");
    if let Some(slash) = normalized.rfind('/') {
        serde_json::json!({
            "dir": &normalized[..=slash],
            "name": &normalized[slash + 1..],
        })
    } else {
        serde_json::json!({ "dir": "", "name": normalized })
    }
}

#[derive(Default)]
struct ChangeDirAccumulator {
    dirs: std::collections::BTreeMap<String, ChangeDirAccumulator>,
    files: Vec<serde_json::Value>,
}

fn materialize_change_dir(dir: &ChangeDirAccumulator, prefix: &str) -> Vec<serde_json::Value> {
    let mut dir_nodes = Vec::new();
    for (name, child) in &dir.dirs {
        let mut compact_name = name.clone();
        let mut compact_prefix = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        let mut node = child;
        while node.dirs.len() == 1 && node.files.is_empty() {
            let (only_name, only_child) = node.dirs.iter().next().expect("one child dir");
            compact_name = format!("{compact_name}/{only_name}");
            compact_prefix = format!("{compact_prefix}/{only_name}");
            node = only_child;
        }
        dir_nodes.push(serde_json::json!({
            "kind": "dir",
            "name": compact_name,
            "path": compact_prefix,
            "children": materialize_change_dir(node, &compact_prefix),
        }));
    }
    let mut files = dir.files.clone();
    files.sort_by(|a, b| {
        a.get("path")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .cmp(
                b.get("path")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )
    });
    let file_nodes = files
        .into_iter()
        .map(|change| serde_json::json!({ "kind": "file", "change": change }))
        .collect::<Vec<_>>();
    dir_nodes.extend(file_nodes);
    dir_nodes
}

pub fn build_change_tree(changes: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let mut root = ChangeDirAccumulator::default();
    for change in changes {
        let path = change
            .get("path")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let mut segments = path
            .replace('\\', "/")
            .split('/')
            .filter(|segment| !segment.is_empty())
            .map(str::to_string)
            .collect::<Vec<_>>();
        if segments.pop().is_none() {
            continue;
        }
        let mut cursor = &mut root;
        for segment in segments {
            cursor = cursor.dirs.entry(segment).or_default();
        }
        cursor.files.push(change.clone());
    }
    materialize_change_dir(&root, "")
}

pub fn flatten_change_tree(
    nodes: &[serde_json::Value],
    collapsed: &[String],
    depth: u64,
) -> Vec<serde_json::Value> {
    let mut rows = Vec::new();
    for node in nodes {
        if node.get("kind").and_then(serde_json::Value::as_str) == Some("file") {
            rows.push(serde_json::json!({
                "kind": "file",
                "change": node.get("change").cloned().unwrap_or(serde_json::Value::Null),
                "depth": depth,
            }));
            continue;
        }
        let path = node
            .get("path")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        rows.push(serde_json::json!({
            "kind": "dir",
            "name": node.get("name").cloned().unwrap_or(serde_json::Value::Null),
            "path": path,
            "depth": depth,
        }));
        if !collapsed
            .iter()
            .any(|collapsed_path| collapsed_path == path)
        {
            let children = node
                .get("children")
                .and_then(serde_json::Value::as_array)
                .cloned()
                .unwrap_or_default();
            rows.extend(flatten_change_tree(&children, collapsed, depth + 1));
        }
    }
    rows
}
