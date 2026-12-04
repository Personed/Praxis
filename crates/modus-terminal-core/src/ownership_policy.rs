//! Stable production-intent decision API for SEC-05 terminal ownership.
//!
//! Pure input-to-decision functions; the TypeScript terminal tools remain the
//! live enforcement path until the Rust terminal owner is wired.

use serde::Serialize;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOwnershipInput {
    pub terminal_session_id: Option<String>,
    pub terminal_origin: String,
    pub terminal_workspace_id: String,
    pub context_session_id: Option<String>,
    pub context_workspace_id: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOwnershipDecision {
    pub allowed: bool,
    pub reason: &'static str,
}

/// Decide whether a terminal operation may act on a terminal already known to
/// exist. Unknown terminal IDs are an existence failure in the caller; this API
/// is the ownership/visibility decision only.
pub fn decide_terminal_ownership(input: &TerminalOwnershipInput) -> TerminalOwnershipDecision {
    if input.context_workspace_id.is_empty() {
        return TerminalOwnershipDecision {
            allowed: false,
            reason: "missing-context-workspace",
        };
    }
    let same_session = input
        .context_session_id
        .as_ref()
        .is_some_and(|session| input.terminal_session_id.as_ref() == Some(session));
    if same_session {
        return TerminalOwnershipDecision {
            allowed: true,
            reason: "same-agent-session",
        };
    }
    if input.terminal_origin == "user" && input.terminal_workspace_id == input.context_workspace_id
    {
        return TerminalOwnershipDecision {
            allowed: true,
            reason: "user-terminal-same-workspace",
        };
    }
    TerminalOwnershipDecision {
        allowed: false,
        reason: "foreign-session-or-workspace",
    }
}
