//! Pure PlanBuild finalization decisions of the agent runtime.

use std::collections::HashSet;

use crate::runtime_session_support::normalize_workspace_path_for_platform;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlanBuildCompletionStatus {
    Built,
    NotBuilt,
}

/// A build plan is built only when the completed run produced a current,
/// untruncated workspace diff with at least one changed file attributable to a
/// source write recorded for that run. Paths are normalized before comparison.
pub fn plan_build_completion_status(
    has_changes: bool,
    truncated: bool,
    file_count: f64,
    source_write_paths: &[String],
    changed_paths: &[String],
    platform: &str,
) -> PlanBuildCompletionStatus {
    if !has_changes || truncated || !(file_count > 0.0) {
        return PlanBuildCompletionStatus::NotBuilt;
    }
    let source_write_paths = source_write_paths
        .iter()
        .map(|path| normalize_workspace_path_for_platform(path, platform))
        .collect::<HashSet<_>>();
    let changed_paths = changed_paths
        .iter()
        .map(|path| normalize_workspace_path_for_platform(path, platform))
        .collect::<HashSet<_>>();
    if source_write_paths
        .iter()
        .any(|path| changed_paths.contains(path))
    {
        PlanBuildCompletionStatus::Built
    } else {
        PlanBuildCompletionStatus::NotBuilt
    }
}

/// QA proof supplied by the latest harness QA emission. Unknown or incomplete
/// statuses are intentionally not accepted as build proof.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PlanBuildQaProof<'a> {
    pub required: bool,
    pub status: &'a str,
}

/// Whether the latest QA result is acceptable proof for marking a plan built.
/// `user_confirmed` is deliberately insufficient because it means automated
/// evidence was not verified. Optional QA may be absent only as an explicit
/// `not_required` result.
pub fn plan_build_qa_accepts_built(qa: Option<PlanBuildQaProof<'_>>) -> bool {
    let Some(qa) = qa else {
        return false;
    };
    if qa.required {
        qa.status == "passed"
    } else {
        qa.status == "passed" || qa.status == "not_required"
    }
}
