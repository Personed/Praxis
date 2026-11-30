//! Pure branch menu grouping contracts.

pub fn branch_menu_groups(
    locals: &[serde_json::Value],
    remotes: &[serde_json::Value],
    current: Option<&str>,
    busy: Option<&str>,
) -> Vec<serde_json::Value> {
    let mut local_items = Vec::new();
    for branch in locals {
        let name = branch
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let mut item = serde_json::json!({
            "value": format!("local:{name}"),
            "label": if busy == Some(name) { format!("{name}…") } else { name.to_string() },
        });
        if branch
            .get("worktreePath")
            .and_then(serde_json::Value::as_str)
            .is_some()
        {
            item["meta"] = serde_json::Value::String("worktree".to_string());
        }
        if current == Some(name) {
            item["current"] = serde_json::Value::Bool(true);
        }
        local_items.push(item);
    }
    if local_items.is_empty() {
        local_items.push(serde_json::json!({
            "value": "local:none",
            "label": "No local branches",
            "disabled": true,
        }));
    }
    let mut groups = vec![serde_json::json!({ "label": "Local", "items": local_items })];
    if !remotes.is_empty() {
        groups.push(serde_json::json!({
            "label": "Remote",
            "items": remotes.iter().map(|branch| {
                let name = branch.get("name").and_then(serde_json::Value::as_str).unwrap_or("");
                serde_json::json!({
                    "value": format!("remote:{name}"),
                    "label": name,
                    "meta": "remote",
                })
            }).collect::<Vec<_>>(),
        }));
    }
    let worktrees = locals
        .iter()
        .filter(|branch| {
            branch
                .get("worktreePath")
                .and_then(serde_json::Value::as_str)
                .is_some()
        })
        .map(|branch| {
            let name = branch
                .get("name")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            serde_json::json!({
                "value": format!("worktree:{name}"),
                "label": name,
                "meta": "linked",
            })
        })
        .collect::<Vec<_>>();
    if !worktrees.is_empty() {
        groups.push(serde_json::json!({ "label": "Worktrees", "items": worktrees }));
    }
    groups
}
