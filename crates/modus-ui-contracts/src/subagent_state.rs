//! Pure pending request and subagent status projection contracts.

fn json_id(value: &serde_json::Value, key: &str) -> String {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

/// Newest unresolved permission request, preserving the renderer's Map
/// reinsertion semantics for repeated request ids.
pub fn latest_pending_permission_request(
    events: &[serde_json::Value],
) -> Option<serde_json::Value> {
    let mut pending: Vec<(String, serde_json::Value)> = Vec::new();
    for wrapper in events {
        let Some(event) = wrapper.get("event") else {
            continue;
        };
        match event.get("type").and_then(serde_json::Value::as_str) {
            Some("permission.requested") => {
                if let Some(request) = event.get("request") {
                    let id = json_id(request, "id");
                    pending.retain(|(existing, _)| existing != &id);
                    pending.push((id, request.clone()));
                }
            }
            Some("permission.resolved") => {
                let id = json_id(event, "requestId");
                pending.retain(|(existing, _)| existing != &id);
            }
            _ => {}
        }
    }
    pending.last().map(|(_, request)| request.clone())
}

/// Newest still-unanswered `ask_user` request. Run lifecycle events clear
/// pending requests, and a resolution is final even if replay order is odd.
pub fn latest_pending_question_request(events: &[serde_json::Value]) -> Option<serde_json::Value> {
    let resolved: std::collections::HashSet<String> = events
        .iter()
        .filter_map(|wrapper| wrapper.get("event"))
        .filter(|event| {
            event.get("type").and_then(serde_json::Value::as_str) == Some("question.resolved")
        })
        .map(|event| json_id(event, "requestId"))
        .collect();
    let mut pending: Vec<(String, serde_json::Value)> = Vec::new();
    for wrapper in events {
        let Some(event) = wrapper.get("event") else {
            continue;
        };
        match event.get("type").and_then(serde_json::Value::as_str) {
            Some("run.started")
            | Some("run.completed")
            | Some("run.failed")
            | Some("run.cancelled")
            | Some("run.blocked") => pending.clear(),
            Some("question.requested") => {
                if let Some(request) = event.get("request") {
                    let id = json_id(request, "id");
                    if resolved.contains(&id) {
                        continue;
                    }
                    pending.retain(|(existing, _)| existing != &id);
                    pending.push((id, request.clone()));
                }
            }
            Some("question.resolved") => {
                let id = json_id(event, "requestId");
                pending.retain(|(existing, _)| existing != &id);
            }
            _ => {}
        }
    }
    pending.last().map(|(_, request)| request.clone())
}

/// Whether a child session is actively executing rather than settled/waiting.
pub fn is_subagent_session_live(status: &str) -> bool {
    status == "starting" || status == "running"
}

/// Composer working-rail rule: live sessions plus blocked sessions needing input.
pub fn is_subagent_session_working(status: &str) -> bool {
    is_subagent_session_live(status) || status == "blocked"
}

/// Deterministic subagent color using the renderer's 31-multiplicative UTF-16 hash.
pub fn subagent_color(id: &str) -> &'static str {
    const COLORS: [&str; 6] = [
        "#e05252", "#d97b2b", "#18a058", "#168acd", "#8b5cf6", "#c026d3",
    ];
    let mut hash = 0u32;
    for unit in id.encode_utf16() {
        hash = hash.wrapping_mul(31).wrapping_add(u32::from(unit));
    }
    COLORS[(hash as usize) % COLORS.len()]
}

fn subagent_tool_phrase(name: &str) -> String {
    match name {
        "read" => return "Reading files".to_string(),
        "grep" | "find" => return "Searching the codebase".to_string(),
        "ls" => return "Listing files".to_string(),
        "edit" | "write" => return "Editing files".to_string(),
        "bash" => return "Running commands".to_string(),
        _ => {}
    }
    let mut rest = name;
    if let Some(after_prefix) = name.strip_prefix("mcp_") {
        rest = match after_prefix.find('_') {
            Some(separator) if separator > 0 => &after_prefix[separator + 1..],
            _ => after_prefix,
        };
    }
    let words: Vec<&str> = rest
        .split(['_', ' '])
        .filter(|word| !word.is_empty())
        .collect();
    if words.is_empty() {
        return "Working".to_string();
    }
    let lower = words[0].to_lowercase();
    let stem = if lower.ends_with('e') && lower.chars().count() > 2 {
        lower[..lower.len() - 1].to_string()
    } else {
        lower
    };
    let mut chars = stem.chars();
    let head = match chars.next() {
        Some(first) => format!("{}{}ing", first.to_uppercase(), chars.as_str()),
        None => "Working".to_string(),
    };
    std::iter::once(head)
        .chain(words.iter().skip(1).map(ToString::to_string))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Lower-row copy from authoritative subagent status plus optional live activity.
pub fn subagent_activity_label(status: &str, activity: Option<&serde_json::Value>) -> String {
    if status == "running" {
        let kind = activity
            .and_then(|value| value.get("kind"))
            .and_then(serde_json::Value::as_str);
        if kind.is_none() || kind == Some("thinking") {
            return "Thinking".to_string();
        }
        if kind == Some("writing") {
            return "Writing the response".to_string();
        }
        let name = activity
            .and_then(|value| value.get("name"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        return subagent_tool_phrase(name);
    }
    match status {
        "blocked" => "Waiting for approval",
        "failed" => "Subagent stopped",
        "cancelled" => "Stopped",
        _ => "Completed",
    }
    .to_string()
}
