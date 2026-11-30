use serde_json::Value;

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
}

fn list(value: Option<&Value>) -> Option<String> {
    let items: Vec<&str> = value?
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .collect();
    (!items.is_empty()).then(|| items.join(", "))
}

/// Prompt handed to the parent agent when it should resolve a subagent worktree conflict.
pub fn conflict_resolution_prompt(session: &Value, parent_cwd: Option<&str>) -> String {
    let worktree = session.get("subagentWorktree");
    let title = text(session, "subagentTask")
        .or_else(|| text(session, "title"))
        .unwrap_or("unknown");
    let session_cwd = text(session, "cwd").unwrap_or("unknown");
    let main_workspace = parent_cwd.unwrap_or(session_cwd);
    let branch = worktree
        .and_then(|value| text(value, "branch"))
        .unwrap_or("unknown");
    let path = worktree
        .and_then(|value| text(value, "path"))
        .unwrap_or(session_cwd);
    let base_sha = worktree
        .and_then(|value| text(value, "baseSha"))
        .unwrap_or("unknown");
    let changed_files = worktree
        .and_then(|value| value.get("changedFiles"))
        .and_then(|value| list(Some(value)))
        .unwrap_or_else(|| "unknown".to_string());
    let conflict_files = worktree
        .and_then(|value| value.get("conflictFiles"))
        .and_then(|value| list(Some(value)))
        .unwrap_or_else(|| "run git status to inspect unresolved files".to_string());
    format!(
        "Resolve the merge conflicts from subagent \"{title}\".

Context:
- Main workspace: {main_workspace}
- Subagent branch: {branch}
- Subagent worktree: {path}
- Base SHA: {base_sha}
- Changed files: {changed_files}
- Conflict files: {conflict_files}

The merge is already open in the main workspace. Inspect git status, conflict markers, and the relevant diffs. Preserve both intents where correct, resolve the files, run the relevant checks, and summarize what you changed. Do not commit."
    )
}
