//! Stable production-intent decision API for SEC-10 explicit subagent admission.

use serde::Serialize;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentAdmissionDecision {
    pub allowed: bool,
    pub reason: &'static str,
    pub explicit: bool,
}

/// Decide explicit subagent admission before routing, dispatch, model lookup,
/// or persistence. `role_available` must come from the trusted resolver; this
/// pure function never guesses names or performs fuzzy fallback.
pub fn decide_subagent_admission(
    explicit_role: Option<&str>,
    role_available: bool,
) -> SubagentAdmissionDecision {
    match explicit_role {
        Some(role) if !role.trim().is_empty() && role_available => SubagentAdmissionDecision {
            allowed: true,
            reason: "explicit-available-subagent",
            explicit: true,
        },
        Some(role) if !role.trim().is_empty() => SubagentAdmissionDecision {
            allowed: false,
            reason: "unknown-explicit-subagent",
            explicit: true,
        },
        _ => SubagentAdmissionDecision {
            allowed: true,
            reason: "generic-or-route-selected-delegation",
            explicit: false,
        },
    }
}
