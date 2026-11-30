use serde::{Deserialize, Serialize};

const BACKSLASH: char = '\u{5c}';

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubagentWorktreeInfo {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub branch: String,
    #[serde(default)]
    pub base_sha: String,
    #[serde(default)]
    pub integration_status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed_files: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict_files: Option<Vec<String>>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubagentParentGitStatus {
    #[serde(default)]
    pub merge_in_progress: bool,
    #[serde(default)]
    pub staged_count: Option<f64>,
    #[serde(default)]
    pub unstaged_count: Option<f64>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubagentWorktreeStats {
    pub file_count: i64,
    pub added: i64,
    pub removed: i64,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubagentWorktreeSession {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub subagent_worktree: Option<SubagentWorktreeInfo>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SubagentWorktreeActionId {
    Review,
    Apply,
    Open,
    Abort,
    ResolveConflict,
    Cleanup,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct SubagentWorktreeAction {
    pub id: SubagentWorktreeActionId,
    pub index: u8,
    pub label: &'static str,
    pub description: String,
    pub disabled: bool,
    pub recommended: bool,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubagentWorktreeStatsChip {
    pub file_count: i64,
    pub file_noun: &'static str,
    pub added: i64,
    pub removed: i64,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct SubagentWorktreeReviewCardModel {
    pub title: &'static str,
    pub detail: String,
    pub branch: String,
    pub stats: Option<SubagentWorktreeStatsChip>,
    pub actions: Vec<SubagentWorktreeAction>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubagentConflictChoiceModel {
    pub branch: String,
    pub files_preview: Option<String>,
    pub disabled: bool,
    pub ask_root_label: &'static str,
    pub abort_label: &'static str,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SubagentComposerReplacement {
    ConflictChoice,
    ReviewCard,
    None,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubagentWorktreeWatchTarget {
    pub session_id: String,
    pub path: String,
    pub base: String,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubagentWorktreeWatchPlan {
    pub targets: Vec<SubagentWorktreeWatchTarget>,
    pub paths: Vec<String>,
    pub normalized_paths: Vec<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubagentWorktreeActionTargets {
    pub review_cwd: String,
    pub open_cwd: String,
    pub open_path: String,
}

fn is_busy(busy: Option<&str>) -> bool {
    busy.is_some_and(|value| !value.is_empty())
}

/// Review card visibility: every worktree except a cleaned one keeps its card.
pub fn should_show_subagent_worktree_review_card(worktree: Option<&SubagentWorktreeInfo>) -> bool {
    worktree.is_some_and(|worktree| worktree.integration_status != "cleaned")
}

pub fn subagent_worktree_apply_blocked_reason(
    status: Option<&SubagentParentGitStatus>,
) -> Option<&'static str> {
    let status = status?;
    if status.merge_in_progress {
        return Some(
            "Commit or abort the pending worktree apply before applying another worktree.",
        );
    }
    let dirty = status.staged_count.unwrap_or(0.0) + status.unstaged_count.unwrap_or(0.0);
    (dirty > 0.0).then_some("Apply requires a clean main workspace.")
}

pub fn subagent_worktree_review_card_model(
    worktree: &SubagentWorktreeInfo,
    apply_blocked_reason: Option<&str>,
    busy: Option<&str>,
    merge_in_progress: bool,
    stats: Option<&SubagentWorktreeStats>,
) -> SubagentWorktreeReviewCardModel {
    let status = worktree.integration_status.as_str();
    let can_apply = status == "ready";
    let can_abort = status == "applied" && merge_in_progress;
    let can_cleanup = status == "no_changes" || (status == "applied" && !merge_in_progress);
    let title = match status {
        "applied" => "Worktree applied",
        "conflict" => "Resolve this paused apply?",
        "no_changes" => "No changes to apply",
        _ => "Apply this subagent worktree?",
    };
    let detail = match status {
        "applied" if merge_in_progress => {
            "Commit or abort before applying another worktree.".to_string()
        }
        "applied" => "Review is complete; cleanup is available.".to_string(),
        "conflict" => "Choose how to handle the merge conflicts in the main workspace.".to_string(),
        "no_changes" => "This worktree does not have changes against its base.".to_string(),
        _ => apply_blocked_reason
            .unwrap_or("Review the diff, then apply it to the main workspace.")
            .to_string(),
    };
    let busy_disabled = is_busy(busy);
    let action =
        |id, index, label, description: &str, disabled, recommended| SubagentWorktreeAction {
            id,
            index,
            label,
            description: description.to_string(),
            disabled,
            recommended,
        };
    let mut actions = vec![action(
        SubagentWorktreeActionId::Review,
        1,
        "Review diff",
        "Open this worktree diff in the Changes panel.",
        false,
        false,
    )];
    if can_apply {
        actions.push(action(
            SubagentWorktreeActionId::Apply,
            2,
            if busy == Some("apply") {
                "Applying..."
            } else {
                "Apply worktree"
            },
            apply_blocked_reason
                .unwrap_or("Merge this worktree into the main workspace for review."),
            busy_disabled || apply_blocked_reason.is_some_and(|reason| !reason.is_empty()),
            true,
        ));
    }
    actions.push(action(
        SubagentWorktreeActionId::Open,
        if can_apply { 3 } else { 2 },
        "Open worktree",
        "Open the isolated worktree folder.",
        busy_disabled,
        false,
    ));
    if can_abort {
        actions.push(action(
            SubagentWorktreeActionId::Abort,
            3,
            if busy == Some("abort") {
                "Aborting..."
            } else {
                "Abort apply"
            },
            "Run git merge --abort and return this worktree to ready.",
            busy_disabled,
            false,
        ));
    }
    if status == "conflict" {
        actions.push(action(
            SubagentWorktreeActionId::ResolveConflict,
            3,
            "Resolve conflict",
            "Choose whether root, you, or git merge --abort handles this conflict.",
            busy_disabled,
            true,
        ));
    }
    if can_cleanup {
        actions.push(action(
            SubagentWorktreeActionId::Cleanup,
            3,
            if busy == Some("cleanup") {
                "Cleaning..."
            } else {
                "Cleanup"
            },
            "Remove the completed worktree.",
            busy_disabled,
            false,
        ));
    }
    SubagentWorktreeReviewCardModel {
        title,
        detail,
        branch: worktree.branch.clone(),
        stats: stats
            .filter(|stats| stats.file_count > 0)
            .map(|stats| SubagentWorktreeStatsChip {
                file_count: stats.file_count,
                file_noun: if stats.file_count == 1 {
                    "file"
                } else {
                    "files"
                },
                added: stats.added,
                removed: stats.removed,
            }),
        actions,
    }
}

pub fn subagent_conflict_choice_model(
    worktree: &SubagentWorktreeInfo,
    busy: Option<&str>,
) -> SubagentConflictChoiceModel {
    let files = worktree.conflict_files.as_deref().unwrap_or_default();
    let files_preview = (!files.is_empty()).then(|| {
        let shown = files
            .iter()
            .take(4)
            .map(String::as_str)
            .collect::<Vec<_>>()
            .join(", ");
        if files.len() > 4 {
            format!("{shown}, +{}", files.len() - 4)
        } else {
            shown
        }
    });
    SubagentConflictChoiceModel {
        branch: worktree.branch.clone(),
        files_preview,
        disabled: is_busy(busy),
        ask_root_label: if busy == Some("resolve") {
            "Asking root..."
        } else {
            "Ask root to resolve"
        },
        abort_label: if busy == Some("abort") {
            "Aborting..."
        } else {
            "Abort apply"
        },
    }
}

pub fn subagent_composer_replacement(
    session_id: &str,
    worktree: Option<&SubagentWorktreeInfo>,
    conflict_choice_session_id: Option<&str>,
) -> SubagentComposerReplacement {
    if worktree.is_some_and(|worktree| worktree.integration_status == "conflict")
        && conflict_choice_session_id == Some(session_id)
    {
        SubagentComposerReplacement::ConflictChoice
    } else if should_show_subagent_worktree_review_card(worktree) {
        SubagentComposerReplacement::ReviewCard
    } else {
        SubagentComposerReplacement::None
    }
}

pub fn subagent_conflict_choice_after_apply(
    session_id: &str,
    updated: Option<&SubagentWorktreeInfo>,
) -> Option<String> {
    updated
        .is_some_and(|worktree| worktree.integration_status == "conflict")
        .then(|| session_id.to_string())
}

pub fn normalize_subagent_worktree_path(path: Option<&str>) -> String {
    path.unwrap_or_default()
        .replace(BACKSLASH, "/")
        .trim_end_matches('/')
        .to_lowercase()
}

fn push_unique(values: &mut Vec<String>, value: String) {
    if !values.contains(&value) {
        values.push(value);
    }
}

pub fn subagent_worktree_watch_plan(
    sessions: &[SubagentWorktreeSession],
) -> SubagentWorktreeWatchPlan {
    let mut plan = SubagentWorktreeWatchPlan::default();
    for session in sessions {
        let Some(worktree) = session.subagent_worktree.as_ref() else {
            continue;
        };
        if worktree.path.is_empty()
            || worktree.base_sha.is_empty()
            || !should_show_subagent_worktree_review_card(Some(worktree))
        {
            continue;
        }
        plan.targets.push(SubagentWorktreeWatchTarget {
            session_id: session.id.clone(),
            path: worktree.path.clone(),
            base: worktree.base_sha.clone(),
        });
        push_unique(&mut plan.paths, worktree.path.clone());
    }
    for path in &plan.paths {
        let normalized = normalize_subagent_worktree_path(Some(path));
        push_unique(&mut plan.normalized_paths, normalized);
    }
    plan
}

pub fn subagent_worktree_action_targets(
    session: &SubagentWorktreeSession,
    parent_cwd: Option<&str>,
) -> SubagentWorktreeActionTargets {
    let worktree_path = session
        .subagent_worktree
        .as_ref()
        .map_or_else(|| session.cwd.clone(), |worktree| worktree.path.clone());
    SubagentWorktreeActionTargets {
        review_cwd: worktree_path.clone(),
        open_cwd: parent_cwd.unwrap_or(&session.cwd).to_string(),
        open_path: worktree_path,
    }
}
