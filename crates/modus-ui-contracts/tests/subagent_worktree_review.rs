use modus_ui_contracts::{
    SubagentParentGitStatus, SubagentWorktreeInfo, SubagentWorktreeSession, SubagentWorktreeStats,
    normalize_subagent_worktree_path, should_show_subagent_worktree_review_card,
    subagent_composer_replacement, subagent_conflict_choice_after_apply,
    subagent_conflict_choice_model, subagent_worktree_action_targets,
    subagent_worktree_apply_blocked_reason, subagent_worktree_review_card_model,
    subagent_worktree_watch_plan,
};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: Value,
    expected: Value,
}

fn field<T: DeserializeOwned>(input: &Value, key: &str) -> T {
    serde_json::from_value(input.get(key).cloned().unwrap_or(Value::Null))
        .unwrap_or_else(|error| panic!("decode {key}: {error}"))
}

#[test]
fn subagent_worktree_review_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/subagent-worktree-review.cases.json"
    ))
    .expect("parse fixture");
    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "show" => {
                let worktree: Option<SubagentWorktreeInfo> = field(input, "worktree");
                json!(should_show_subagent_worktree_review_card(worktree.as_ref()))
            }
            "applyBlockedReason" => {
                let status: Option<SubagentParentGitStatus> = field(input, "status");
                json!(subagent_worktree_apply_blocked_reason(status.as_ref()))
            }
            "reviewCard" => {
                let worktree: SubagentWorktreeInfo = field(input, "worktree");
                let reason: Option<String> = field(input, "applyBlockedReason");
                let busy: Option<String> = field(input, "busy");
                let stats: Option<SubagentWorktreeStats> = field(input, "stats");
                json!(subagent_worktree_review_card_model(
                    &worktree,
                    reason.as_deref(),
                    busy.as_deref(),
                    field(input, "mergeInProgress"),
                    stats.as_ref(),
                ))
            }
            "conflictChoice" => {
                let worktree: SubagentWorktreeInfo = field(input, "worktree");
                let busy: Option<String> = field(input, "busy");
                json!(subagent_conflict_choice_model(&worktree, busy.as_deref()))
            }
            "composerReplacement" => {
                let session_id: String = field(input, "sessionId");
                let worktree: Option<SubagentWorktreeInfo> = field(input, "worktree");
                let choice: Option<String> = field(input, "conflictChoiceSessionId");
                json!(subagent_composer_replacement(
                    &session_id,
                    worktree.as_ref(),
                    choice.as_deref(),
                ))
            }
            "conflictChoiceAfterApply" => {
                let session_id: String = field(input, "sessionId");
                let updated: SubagentWorktreeSession = field(input, "updated");
                json!(subagent_conflict_choice_after_apply(
                    &session_id,
                    updated.subagent_worktree.as_ref(),
                ))
            }
            "normalizePath" => {
                let path: Option<String> = field(input, "path");
                json!(normalize_subagent_worktree_path(path.as_deref()))
            }
            "watchPlan" => {
                let sessions: Vec<SubagentWorktreeSession> = field(input, "sessions");
                json!(subagent_worktree_watch_plan(&sessions))
            }
            "actionTargets" => {
                let session: SubagentWorktreeSession = field(input, "session");
                let parent_cwd: Option<String> = field(input, "parentCwd");
                json!(subagent_worktree_action_targets(
                    &session,
                    parent_cwd.as_deref()
                ))
            }
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
