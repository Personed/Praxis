//! Pure run-card metadata, activity projection, and session state contracts.

use serde::Deserialize;

#[derive(Debug, Clone, Copy)]
pub struct RunCardToolMeta {
    pub verb: &'static str,
    pub active_verb: Option<&'static str>,
    pub primary_arg_key: Option<&'static str>,
}

const fn rc_meta(
    verb: &'static str,
    active_verb: Option<&'static str>,
    primary_arg_key: Option<&'static str>,
) -> RunCardToolMeta {
    RunCardToolMeta {
        verb,
        active_verb,
        primary_arg_key,
    }
}

/// Serializable display metadata needed by the run-card projection. This mirrors
/// the lookup order of `getToolUiMeta`; MCP tools are dynamic and handled by
/// `run_card_tool_parts`.
pub fn run_card_tool_ui_meta(name: &str) -> Option<RunCardToolMeta> {
    if name.starts_with("mcp_") {
        return None;
    }
    Some(match name {
        "read" => rc_meta("Read", Some("Reading"), Some("path")),
        "bash" => rc_meta("Ran", Some("Running"), Some("command")),
        "edit" => rc_meta("Edited", Some("Editing"), Some("path")),
        "write" => rc_meta("Created", Some("Creating"), Some("path")),
        "grep" => rc_meta("Grepped", Some("Searching"), Some("pattern")),
        "find" => rc_meta("Searched", Some("Searching"), Some("pattern")),
        "ls" => rc_meta("Listed", Some("Listing"), Some("path")),
        "terminal_run" => rc_meta("Terminal", Some("Running"), Some("command")),
        "terminal_read" => rc_meta("Read terminal", None, Some("terminal_id")),
        "terminal_list" => rc_meta("Listed terminals", None, None),
        "terminal_write" => rc_meta("Sent input", None, Some("input")),
        "terminal_kill" => rc_meta("Killed terminal", None, Some("terminal_id")),
        "launch_app" => rc_meta("Launched app", None, Some("path")),
        "fast_codebase" => rc_meta("Fast Codebase", None, Some("query")),
        "visual_write" => rc_meta("Visual", None, Some("title")),
        "todo_write" => rc_meta("Updated to-dos", None, None),
        "plan_write" => rc_meta("Plan", None, Some("title")),
        "ask_user" => rc_meta("Asking", None, None),
        "propose_automation" => rc_meta(
            "Proposed automation",
            Some("Preparing automation"),
            Some("name"),
        ),
        "task" => rc_meta("Started subagent", None, Some("description")),
        "wait" => rc_meta("Waited", None, Some("timeout_ms")),
        "get_goal" => rc_meta("Checked goal", Some("Checking goal"), None),
        "create_goal" => rc_meta("Set goal", Some("Setting goal"), Some("objective")),
        "complete_goal" => rc_meta("Completed goal", Some("Completing goal"), Some("summary")),
        "web_search" => rc_meta("Searched the web", None, Some("query")),
        "web_fetch" => rc_meta("Fetched", None, Some("url")),
        "browser_tabs" => rc_meta("Browser tabs", None, Some("action")),
        "browser_cdp" => rc_meta("Sent CDP", None, Some("method")),
        "browser_events" => rc_meta("Read browser events", None, None),
        "browser_snapshot" => rc_meta("Captured snapshot", None, None),
        "browser_screenshot" => rc_meta("Captured page", None, None),
        _ => return None,
    })
}

fn run_card_tool_parts(name: &str) -> (String, Option<String>, Option<&'static str>) {
    if let Some(rest) = name.strip_prefix("mcp_") {
        return (
            rest.split('_').next().unwrap_or(rest).to_string(),
            None,
            None,
        );
    }
    match run_card_tool_ui_meta(name) {
        Some(meta) => (
            meta.verb.to_string(),
            meta.active_verb.map(ToString::to_string),
            meta.primary_arg_key,
        ),
        None => (name.to_string(), None, None),
    }
}

fn truncate_middle(value: &str, max: usize) -> String {
    if value.chars().count() <= max {
        return value.to_string();
    }
    let half = (max - 1) / 2;
    let prefix: String = value.chars().take(half).collect();
    let suffix_vec: Vec<char> = value.chars().rev().take(half).collect();
    let suffix: String = suffix_vec.iter().rev().collect();
    format!("{prefix}…{suffix}")
}

fn target_label(args: Option<&serde_json::Value>, key: Option<&str>) -> String {
    let (Some(args), Some(key)) = (args, key) else {
        return String::new();
    };
    let raw = match args.get(key) {
        Some(serde_json::Value::String(text)) => text.clone(),
        Some(serde_json::Value::Number(number)) => number.to_string(),
        _ => return String::new(),
    };
    let text = raw.trim();
    if text.is_empty() {
        String::new()
    } else {
        format!(" {}", truncate_middle(text, 44))
    }
}

fn run_card_tool_icon(name: &str) -> &'static str {
    if name.contains("terminal") || name == "bash" {
        "terminal"
    } else if name.contains("browser") || name.contains("web") {
        "globe"
    } else if name.contains("grep") || name.contains("find") || name.contains("search") {
        "search"
    } else if name.contains("write") || name.contains("edit") {
        "pencil"
    } else if name.contains("ls") || name.contains("folder") {
        "folder"
    } else if name.contains("mcp") {
        "cloud"
    } else if name.contains("read") || name.contains("file") {
        "file"
    } else {
        "package"
    }
}

fn rc_string(value: &serde_json::Value, key: &str) -> String {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn rc_bool(value: &serde_json::Value, key: &str) -> bool {
    value
        .get(key)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

fn activity_run_step(item: &serde_json::Value) -> Option<serde_json::Value> {
    match item.get("type").and_then(serde_json::Value::as_str)? {
        "tool" => {
            let name = rc_string(item, "name");
            let complete =
                item.get("isComplete").and_then(serde_json::Value::as_bool) == Some(true);
            let error = rc_bool(item, "isError");
            let running = !complete && !error;
            let (verb, active, key) = run_card_tool_parts(&name);
            let verb = if running {
                active.unwrap_or(verb)
            } else {
                verb
            };
            Some(serde_json::json!({
                "id": rc_string(item, "id"),
                "title": format!("{}{}", verb, target_label(item.get("args"), key)),
                "icon": run_card_tool_icon(&name),
                "state": if error { "failed" } else if complete { "done" } else { "running" },
            }))
        }
        "thought" => Some(serde_json::json!({
            "id": rc_string(item, "id"),
            "title": "Thinking",
            "icon": "spark",
            "state": if rc_bool(item, "streaming") { "running" } else { "done" },
        })),
        "compaction" => {
            let status = rc_string(item, "status");
            Some(serde_json::json!({
                "id": rc_string(item, "id"),
                "title": if status == "running" { "Compacting context" } else { "Context compaction" },
                "icon": "package",
                "state": match status.as_str() {
                    "running" => "running",
                    "done" => "done",
                    "aborted" => "skipped",
                    _ => "failed",
                },
            }))
        }
        "todos" => {
            let updating = rc_bool(item, "updating");
            Some(serde_json::json!({
                "id": rc_string(item, "id"),
                "title": if updating { "Updating to-dos" } else { "To-dos updated" },
                "icon": "file",
                "state": if updating { "running" } else { "done" },
            }))
        }
        "subagent" => {
            let status = rc_string(item, "status");
            let task = rc_string(item, "task");
            let kind = rc_string(item, "subagentType");
            let label = if task.is_empty() { kind } else { task };
            Some(serde_json::json!({
                "id": rc_string(item, "id"),
                "title": format!("Subagent · {}", truncate_middle(&label, 44)),
                "icon": "cloud",
                "state": match status.as_str() {
                    "running" => "running",
                    "completed" => "done",
                    "cancelled" | "blocked" => "skipped",
                    _ => "failed",
                },
            }))
        }
        _ => None,
    }
}

/// Read-only projection of the currently running timeline fold for RunCard.
/// Input blocks are opaque timeline JSON; no fabricated phases are inserted.
pub fn project_activity_run_card(
    blocks: &[serde_json::Value],
    now: f64,
) -> Option<serde_json::Value> {
    let fold = blocks.iter().rev().find(|block| {
        block.get("type").and_then(serde_json::Value::as_str) == Some("work-fold")
            && block
                .get("run")
                .and_then(|run| run.get("status"))
                .and_then(serde_json::Value::as_str)
                == Some("running")
    })?;
    let empty = Vec::new();
    let items = fold
        .get("items")
        .and_then(serde_json::Value::as_array)
        .unwrap_or(&empty);
    let mut flattened = Vec::new();
    for item in items {
        if item.get("type").and_then(serde_json::Value::as_str) == Some("work-activity-group") {
            if let Some(nested) = item.get("items").and_then(serde_json::Value::as_array) {
                flattened.extend(nested.iter().cloned());
            }
        } else {
            flattened.push(item.clone());
        }
    }
    let mut steps: Vec<_> = flattened.iter().filter_map(activity_run_step).collect();
    if steps.is_empty()
        || !steps
            .iter()
            .any(|step| step.get("state").and_then(serde_json::Value::as_str) == Some("running"))
    {
        return None;
    }

    let mut assigned = false;
    for step in &mut steps {
        if step.get("state").and_then(serde_json::Value::as_str) == Some("running") {
            if assigned {
                step["state"] = serde_json::Value::String("pending".to_string());
            } else {
                assigned = true;
            }
        }
    }
    let current = steps
        .iter()
        .find(|step| step.get("state").and_then(serde_json::Value::as_str) == Some("running"))
        .map(|step| rc_string(step, "id"));
    let started_at = fold
        .get("run")
        .and_then(|run| run.get("startedAt"))
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(0.0);
    let mut output = serde_json::Map::new();
    if let Some(current) = current {
        output.insert("current".to_string(), serde_json::Value::String(current));
    }
    output.insert(
        "elapsed".to_string(),
        serde_json::json!(0.0_f64.max((now - started_at) / 1000.0)),
    );
    output.insert("startedAt".to_string(), serde_json::json!(started_at));
    output.insert("steps".to_string(), serde_json::Value::Array(steps));
    Some(serde_json::Value::Object(output))
}

pub const AGENT_NAME_REQUIRED: &str = "Give the agent a name.";
pub const AGENT_NAME_TAKEN: &str = "Another agent already has that name.";
pub const AGENT_MODEL_REQUIRED: &str = "Choose a model for this agent.";
pub const AGENT_MODEL_UNAVAILABLE: &str =
    "That model is not available. Connect its provider or choose another.";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDialogDraft {
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub instructions: String,
    #[serde(default)]
    pub model_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDialogContext {
    pub custom: bool,
    #[serde(default)]
    pub taken_names: Vec<String>,
    #[serde(default)]
    pub available_model_ids: Vec<String>,
    #[serde(default)]
    pub saved_model_id: Option<String>,
}

/// First blocking validation problem of the agent dialog draft, using the same
/// ordering and English IPC-equivalent messages as the renderer model.
pub fn agent_dialog_error(
    draft: &AgentDialogDraft,
    context: &AgentDialogContext,
) -> Option<&'static str> {
    let name = draft.name.trim();
    if name.is_empty() {
        return Some(AGENT_NAME_REQUIRED);
    }
    let key = name.to_lowercase();
    if context
        .taken_names
        .iter()
        .any(|taken| taken.trim().to_lowercase() == key)
    {
        return Some(AGENT_NAME_TAKEN);
    }
    let model_id = draft.model_id.as_str();
    if context.custom && model_id.trim().is_empty() {
        return Some(AGENT_MODEL_REQUIRED);
    }
    if !model_id.is_empty()
        && Some(model_id) != context.saved_model_id.as_deref()
        && !context
            .available_model_ids
            .iter()
            .any(|available| available == model_id)
    {
        return Some(AGENT_MODEL_UNAVAILABLE);
    }
    None
}

/// Whether creating a custom agent requires generated profile instructions
/// before submission.
pub fn needs_profile_generation(instructions: &str, custom: bool) -> bool {
    custom && instructions.trim().is_empty()
}

/// Latest authoritative session run status from newest-first scan of recorded
/// `session.status` events. Events and status payloads are opaque host JSON.
pub fn latest_session_status(events: &[serde_json::Value]) -> serde_json::Value {
    for wrapper in events.iter().rev() {
        let event = wrapper.get("event").unwrap_or(&serde_json::Value::Null);
        if event.get("type").and_then(serde_json::Value::as_str) == Some("session.status") {
            return event
                .get("status")
                .cloned()
                .unwrap_or_else(|| serde_json::json!({ "type": "idle" }));
        }
    }
    serde_json::json!({ "type": "idle" })
}

/// Composer lock/working indicator rule: busy/retry or a prompt still being
/// sent counts unless an abort is already in flight.
pub fn is_chat_running(status: &serde_json::Value, aborting: bool, pending_prompt: bool) -> bool {
    !aborting
        && (status.get("type").and_then(serde_json::Value::as_str) != Some("idle")
            || pending_prompt)
}
