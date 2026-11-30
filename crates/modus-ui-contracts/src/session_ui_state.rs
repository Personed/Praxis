//! Pure session scroll memory and group error decoding contracts.

#[derive(Default)]
pub struct SessionScrollMemory {
    positions: std::collections::HashMap<String, f64>,
}

impl SessionScrollMemory {
    pub fn remember(&mut self, session_id: &str, scroll_top: f64) {
        if session_id.is_empty() {
            return;
        }
        self.positions
            .insert(session_id.to_string(), scroll_top.max(0.0));
    }

    pub fn read(&self, session_id: &str) -> Option<f64> {
        self.positions.get(session_id).copied()
    }
}

const GROUP_ERROR_CODES: &[&str] = &[
    "group-not-found",
    "workspace-not-found",
    "session-not-found",
    "message-not-found",
    "task-not-found",
    "decision-not-found",
    "workspace-mismatch",
    "already-in-group",
    "subagent-session",
    "archived-session",
    "not-a-member",
    "invalid-value",
    "not-owner",
    "not-reviewer",
    "task-taken",
    "invalid-transition",
    "verification-required",
    "permission-denied",
    "stale-task",
    "dependency-cycle",
    "invalid-dependency",
    "stale-evidence",
    "self-review",
    "ambiguous-member",
    "no-git-project",
    "branch-checked-out",
    "call-alone",
    "invalid-text",
    "limit-reached",
    "not-coordinator",
    "coordinator-off",
    "agent-not-found",
    "agent-name-taken",
    "agent-avatar-shape-taken",
    "group-project-required",
    "member-archived",
    "group-min-members",
    "group-max-members",
    "agent-model-required",
    "agent-model-unavailable",
    "session-read-only",
];

pub fn is_group_error_code(value: &str) -> bool {
    GROUP_ERROR_CODES.contains(&value)
}

pub fn decode_group_error_message(input: &str) -> serde_json::Value {
    let prefix = regex::Regex::new(r"\[group-error:([a-z-]+)\]\s*").unwrap();
    let electron_prefix =
        regex::Regex::new(r"^Error invoking remote method '[^']+': (?:\w*Error: )?").unwrap();
    let (code, message) = if let Some(found) = prefix.captures(input) {
        let whole = found.get(0).unwrap();
        let code = found.get(1).unwrap().as_str();
        (
            if is_group_error_code(code) {
                Some(code.to_string())
            } else {
                None
            },
            input[whole.end()..].to_string(),
        )
    } else {
        (None, input.to_string())
    };
    let message = electron_prefix.replace(&message, "").to_string();
    serde_json::json!({ "code": code, "message": message })
}
