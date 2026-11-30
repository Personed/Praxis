use serde_json::Value;

/// Final path segment used when a workspace has no explicit display name.
pub fn approval_project_label(root_path: &str, fallback: &str) -> String {
    root_path
        .replace('\\', "/")
        .split('/')
        .filter(|segment| !segment.is_empty())
        .next_back()
        .unwrap_or(fallback)
        .to_string()
}

/// Ordered, de-duplicated project tabs with the current workspace first.
pub fn approval_project_tabs(
    cwd: Option<&str>,
    workspaces: &[Value],
    fallback: &str,
) -> Vec<Value> {
    let mut seen = Vec::<String>::new();
    let mut tabs = Vec::<Value>::new();
    let mut push = |root_path: &str, display_name: &str| {
        if root_path.is_empty() || seen.iter().any(|entry| entry == root_path) {
            return;
        }
        seen.push(root_path.to_string());
        let display_name = if display_name.is_empty() {
            approval_project_label(root_path, fallback)
        } else {
            display_name.to_string()
        };
        tabs.push(serde_json::json!({
            "rootPath": root_path,
            "displayName": display_name,
        }));
    };

    if let Some(cwd) = cwd.filter(|cwd| !cwd.is_empty()) {
        let display_name = workspaces
            .iter()
            .find(|workspace| workspace.get("rootPath").and_then(Value::as_str) == Some(cwd))
            .and_then(|workspace| workspace.get("displayName"))
            .and_then(Value::as_str)
            .unwrap_or("");
        push(cwd, display_name);
    }
    for workspace in workspaces {
        push(
            workspace
                .get("rootPath")
                .and_then(Value::as_str)
                .unwrap_or(""),
            workspace
                .get("displayName")
                .and_then(Value::as_str)
                .unwrap_or(""),
        );
    }
    tabs
}
