//! Parity with the TypeScript runtime helpers. The fixtures are generated from
//! (and re-checked against) the TypeScript implementation by
//! `apps/desktop/src/main/agent/agent-runtime-rust-parity.test.ts`.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use modus_agent_runtime::active_tool_resolution::{
    ActiveToolResolutionFacts, resolve_active_tool_names,
};
use modus_agent_runtime::compaction_policy::{
    CompactionPolicy, calculate_compaction_metrics, compaction_metrics_value,
    compaction_policy_value, get_compaction_policy,
};
use modus_agent_runtime::compaction_preservation::{
    EvidencePreservationRule, PreservedEvidence, append_preservation_to_summary,
    build_preservation_markdown, filter_preserved_evidence, format_preserved_evidence_markdown,
};
use modus_agent_runtime::compaction_pruner::{
    PruneCandidate, estimate_tokens, identify_prune_candidates, prune_candidate_value,
    prune_candidates, prune_duplicate_tool_results,
};
use modus_agent_runtime::context_engine::{
    ContextUncertaintyCandidate, ContextUncertaintyScore, ScoreContextCandidatesInput,
    score_context_candidates, select_uncertainty_reducing_ids,
};
use modus_agent_runtime::event_normalizer::PiEventNormalizer;
use modus_agent_runtime::intent_turn::previous_intent_turn;
use modus_agent_runtime::orphan_reconciliation::{
    OrphanIdleSettlementFacts, OrphanReconciliationFacts, may_reconcile_orphaned_runs,
    should_settle_session_idle_after_orphan_closure,
};
use modus_agent_runtime::plan_build_admission::{
    PlanBuildStartBusyReads, plan_build_start_busy_blocked,
};
use modus_agent_runtime::plan_build_finalization::{
    PlanBuildCompletionStatus, PlanBuildQaProof, plan_build_completion_status,
    plan_build_qa_accepts_built,
};
use modus_agent_runtime::plan_evidence::plan_evidence_from_qa;
use modus_agent_runtime::project_model_impact::{ProjectModelImpactInput, estimate_project_impact};
use modus_agent_runtime::prompt_queue::{PromptQueueLedger, QueuedPromptItem};
use modus_agent_runtime::qa_output_metadata::{
    QACheckOutputCapture, capture_cargo_test_output_metadata, capture_js_test_output_metadata,
    create_cargo_test_output_metadata, create_js_test_output_metadata,
    extract_shell_tool_output_for_qa, qa_check_output_metadata_value,
};
use modus_agent_runtime::qa_readonly_inspection::recognize_readonly_inspection_command;
use modus_agent_runtime::repeat_guards::{
    DominantSignature, FailureAttempt, FailureLoopAction, HypothesisRepeatAnalysis, JsArgValue,
    RepeatGuardConfigOverrides, RepeatPattern, ToolInvocation, detect_failure_loop,
    detect_repeat_hypothesis, detect_repeat_tools, detect_unproductive_tool_repeat,
    fingerprint_tool_args, repeat_guard_config,
};
use modus_agent_runtime::required_checks::{requested_check_kinds, required_checks_for_run};
use modus_agent_runtime::reverse_runtime::{
    RuntimeOperation, automation_runtime_request, parse_automation_runtime_request,
    parse_runtime_event, parse_runtime_request, runtime_request, validate_operation_result,
};
use modus_agent_runtime::rule_scoping::{
    intelligent_rule_applies, parse_mdc_frontmatter, rule_glob_matches,
};
use modus_agent_runtime::run_cancellation::{
    RunFailureResolution, is_run_cancellation_requested, resolve_run_failure,
    should_cleanup_run_processes_after_abort, should_mark_session_idle_after_turn,
};
use modus_agent_runtime::run_finalization::{
    ExclusiveStartFailureResolution, TurnTerminalOutcome, active_session_ownership_for_run,
    classify_turn_terminal_outcome, delivery_assessment_with_uncertainty,
    resolve_exclusive_start_failure, run_cancelled_event_payload, run_completed_event_payload,
    run_failed_event_payload, run_response_metadata, runtime_error_event_payload,
    settled_run_change_scope, should_attempt_turn_end_capture, should_mark_intent_run_cancelled,
    should_reemit_harness_qa_after_restore,
};
use modus_agent_runtime::runtime_support::{dedupe_tools_by_name, todo_continuation_message};
use modus_agent_runtime::shell_command::classify_shell_command;
use modus_agent_runtime::stream_event_projection::{
    build_turn_images, create_context_usage_event, escape_context_text, is_subagent_busy,
    last_assistant_turn_error, should_persist_subagent_update, should_publish_context_usage,
    subagent_update_from_child_event,
};
use modus_agent_runtime::subagent_prompt::compose_subagent_prompt;
use modus_agent_runtime::task_state::harness_tool_started_invalidates_evidence;
use modus_agent_runtime::tool_filter::{
    TurnToolDecision, disallowed_tool_reason, filtered_turn_tool_names, grow_only_tool_names,
};
use modus_agent_runtime::tool_registry::{
    ToolDescriptor, capabilities_for, is_read_only_safe, matches_selector, resolve_active_tools,
};
use modus_agent_runtime::tool_result_spill::{
    SpillPreviewInput, ToolResultPolicyPatch, evaluate_tool_spill, generate_spill_preview,
};
use modus_agent_runtime::trusted_package_scripts::parse_trusted_package_scripts;
use modus_agent_runtime::turn_activity::{
    ActiveTurnReads, BoolRead, CompactionGateReads, StatusRead, compaction_post_resume_blocked,
    compaction_pre_admission_blocked, has_active_turn_work,
    should_record_project_memory_compaction,
};
use modus_agent_runtime::turn_boundary::{
    BoolRead as BoundaryBoolRead, ContinuationStopReads, IntentGateOwnershipReads,
    PostAbortOwnershipReads, StatusRead as BoundaryStatusRead, StreamingTurnAdmission,
    intent_gate_still_owns_run, session_ownership_after_abort, should_reserve_prompt_preflight,
    should_stop_harness_continuation, streaming_turn_admission,
};
use modus_agent_runtime::turn_continuation::{
    first_qa_todo_continuation_admission, should_admit_post_prompt_continuation,
    should_continue_after_threshold_compaction,
};
use modus_agent_runtime::turn_lane::{
    TurnLaneAdmission, TurnLaneAdmissionFacts, TurnLaneBeginAction, TurnLaneCounters,
    turn_lane_admission, turn_lane_begin, turn_lane_finish, turn_lane_waiting_finished,
};
use modus_agent_runtime::turn_model::{
    TurnModelChoice, TurnModelDeps, TurnModelError, resolve_agent_turn_model,
    resolve_explicit_turn_model, resolve_turn_model, user_turn_prompt_input,
};
use modus_agent_runtime::turn_token_budget::{
    estimate_pi_message_tokens, estimate_turn_token_budget, project_memory_blocks_from_messages,
    remaining_memory_token_budget, rules_blocks_from_system_prompt,
};
use serde_json::{Map, Value};

fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn compaction_reads<'a>(
    row: &'a Value,
    order: Rc<RefCell<Vec<String>>>,
) -> CompactionGateReads<'a> {
    macro_rules! bool_read {
        ($name:literal) => {{
            let row = row;
            let order = Rc::clone(&order);
            Box::new(move || {
                order.borrow_mut().push($name.to_owned());
                row["values"]
                    .get($name)
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
            }) as BoolRead<'a>
        }};
    }
    let status_order = Rc::clone(&order);
    CompactionGateReads {
        plan_build_reserved: bool_read!("planBuildReserved"),
        preflight_reserved: bool_read!("preflightReserved"),
        output_tracker_reserved: bool_read!("outputTrackerReserved"),
        pending_intent_gate: bool_read!("pendingIntentGate"),
        active_run: bool_read!("activeRun"),
        persisted_status: Box::new(move || {
            status_order.borrow_mut().push("persistedStatus".to_owned());
            row["values"]
                .get("persistedStatus")
                .and_then(Value::as_str)
                .map(str::to_owned)
        }) as StatusRead<'a>,
        streaming: bool_read!("streaming"),
        compacting: bool_read!("compacting"),
        preflight_reservation_matches: bool_read!("preflightReservationMatches"),
        idle: bool_read!("idle"),
    }
}

fn active_turn_reads<'a>(row: &'a Value, order: Rc<RefCell<Vec<String>>>) -> ActiveTurnReads<'a> {
    macro_rules! bool_read {
        ($name:literal) => {{
            let row = row;
            let order = Rc::clone(&order);
            Box::new(move || {
                order.borrow_mut().push($name.to_owned());
                row["values"]
                    .get($name)
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
            }) as BoolRead<'a>
        }};
    }
    ActiveTurnReads {
        output_tracker_reserved: bool_read!("outputTrackerReserved"),
        preflight_reserved: bool_read!("preflightReserved"),
        running_background_task: bool_read!("runningBackgroundTask"),
        streaming_or_compacting_runtime: bool_read!("streamingOrCompactingRuntime"),
    }
}

fn boundary_bool_read<'a>(
    row: &'a Value,
    key: &'static str,
    order: &Rc<RefCell<Vec<String>>>,
) -> BoundaryBoolRead<'a> {
    let order = Rc::clone(order);
    Box::new(move || {
        order.borrow_mut().push(key.to_owned());
        row["values"]
            .get(key)
            .and_then(Value::as_bool)
            .unwrap_or(false)
    })
}

fn boundary_status_read<'a>(
    row: &'a Value,
    order: &Rc<RefCell<Vec<String>>>,
) -> BoundaryStatusRead<'a> {
    let order = Rc::clone(order);
    Box::new(move || {
        order.borrow_mut().push("persistedStatus".to_owned());
        row["values"]
            .get("persistedStatus")
            .and_then(Value::as_str)
            .map(str::to_owned)
    })
}

fn expected_order(row: &Value) -> Vec<String> {
    row["order"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn pi_event_normalizer_matches_typescript() {
    let fixture = fixture("pi-event-normalizer.json");
    let mut steps = 0;
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let mut normalizer = PiEventNormalizer::new(
            case["sessionId"].as_str().unwrap(),
            case["idPrefix"].as_str().unwrap(),
        );
        let now = case["nowMs"].as_f64().unwrap();
        for (index, step) in case["steps"].as_array().unwrap().iter().enumerate() {
            let actual = normalizer.normalize(
                &step["event"],
                step.get("runId").and_then(Value::as_str),
                now,
            );
            if step.get("throws") == Some(&Value::Bool(true)) {
                assert!(
                    actual.is_err(),
                    "{name} step {index}: expected a TypeError, got {actual:?}"
                );
            } else {
                let actual = Value::Array(
                    actual.unwrap_or_else(|error| panic!("{name} step {index}: {error}")),
                );
                // Serialized comparison also pins key order.
                assert_eq!(
                    serde_json::to_string(&actual).unwrap(),
                    serde_json::to_string(&step["expected"]).unwrap(),
                    "{name} step {index}"
                );
            }
            steps += 1;
        }
    }
    assert!(steps > 60);
}

struct Deps<'a> {
    row: &'a Value,
    default_calls: Cell<usize>,
}

impl TurnModelDeps for Deps<'_> {
    fn default_model_id(&self) -> Option<String> {
        self.default_calls.set(self.default_calls.get() + 1);
        self.row["deps"]
            .get("defaultModelId")
            .and_then(Value::as_str)
            .map(str::to_owned)
    }
    fn is_usable(&self, model_id: &str) -> bool {
        self.row["deps"]["usable"]
            .as_array()
            .unwrap()
            .iter()
            .any(|id| id == model_id)
    }
}

fn deps(row: &Value) -> Deps<'_> {
    Deps {
        row,
        default_calls: Cell::new(0),
    }
}

fn candidate<'a>(row: &'a Value, key: &str) -> Option<&'a str> {
    row.get(key).and_then(Value::as_str)
}

fn check<T>(row: &Value, actual: Result<T, TurnModelError>, to_value: impl Fn(T) -> Value) {
    match (actual, row.get("error")) {
        (Err(error), Some(expected)) => {
            assert_eq!(error.to_string(), expected.as_str().unwrap(), "{row}")
        }
        (Ok(value), None) => assert_eq!(to_value(value), row["result"], "{row}"),
        (actual, _) => panic!(
            "{row}: mismatched outcome, Rust returned error={}",
            actual.is_err()
        ),
    }
}

fn optional(value: Option<String>) -> Value {
    value.map_or_else(|| Value::String("undefined".to_owned()), Value::String)
}

#[test]
fn turn_model_resolution_matches_typescript() {
    let fixture = fixture("turn-model.json");
    for row in fixture["resolveTurnModel"].as_array().unwrap() {
        check(
            row,
            resolve_turn_model(candidate(row, "candidate"), &deps(row)),
            Value::String,
        );
    }
    for row in fixture["resolveExplicitTurnModel"].as_array().unwrap() {
        let deps = deps(row);
        check(
            row,
            resolve_explicit_turn_model(candidate(row, "candidate"), &deps),
            optional,
        );
        assert_eq!(
            deps.default_calls.get(),
            0,
            "explicit resolution never reads the default: {row}"
        );
    }
    for row in fixture["resolveAgentTurnModel"].as_array().unwrap() {
        let actual = resolve_agent_turn_model(
            candidate(row, "agentModelId"),
            candidate(row, "sessionModelId"),
            row["isAgentSession"].as_bool().unwrap(),
            &deps(row),
        );
        check(row, actual, |choice| {
            choice
                .to_value()
                .unwrap_or_else(|| Value::String("undefined".to_owned()))
        });
    }
    for row in fixture["userTurnPromptInput"].as_array().unwrap() {
        let choice = match row.get("turnModelId") {
            None => TurnModelChoice::Restore,
            Some(Value::Null) => TurnModelChoice::AppDefault,
            Some(model) => TurnModelChoice::Model(model.as_str().unwrap().to_owned()),
        };
        let actual = Value::Object(user_turn_prompt_input(
            row["parsed"].as_object().unwrap(),
            &choice,
        ));
        assert_eq!(
            serde_json::to_string(&actual).unwrap(),
            serde_json::to_string(&row["expected"]).unwrap(),
            "{row}"
        );
    }
}

fn string_vec(row: &Value, key: &str) -> Vec<String> {
    row[key]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn tool_filter_decisions_match_typescript() {
    let fixture = fixture("tool-filter.json");
    for row in fixture["growOnlyToolNames"].as_array().unwrap() {
        let previous = row.get("previous").map(|_| string_vec(row, "previous"));
        let actual = grow_only_tool_names(previous.as_deref(), &string_vec(row, "allowed"));
        assert_eq!(actual, string_vec(row, "expected"), "{row}");
    }
    for row in fixture["filteredTurnToolNames"].as_array().unwrap() {
        let decision = match row["mode"].as_str().unwrap() {
            "off" => TurnToolDecision::Off,
            "fallback" => TurnToolDecision::Fallback,
            "on" => TurnToolDecision::On {
                selected: string_vec(row, "selected"),
            },
            mode => panic!("unknown mode {mode}: {row}"),
        };
        let actual = filtered_turn_tool_names(&string_vec(row, "allowed"), &decision);
        assert_eq!(actual, string_vec(row, "expected"), "{row}");
    }
    for row in fixture["disallowedToolReason"].as_array().unwrap() {
        let actual = disallowed_tool_reason(
            row["toolName"].as_str().unwrap(),
            row["profile"].as_str().unwrap(),
            &string_vec(row, "allowed"),
            &string_vec(row, "allowedOutsidePlan"),
        );
        assert_eq!(actual, row["expected"].as_str().unwrap(), "{row}");
    }
}

#[test]
fn shell_command_classification_matches_typescript() {
    let fixture = fixture("shell-command.json");
    for row in fixture["classifyShellCommand"].as_array().unwrap() {
        let actual = classify_shell_command(row["command"].as_str().unwrap());
        assert_eq!(
            actual.action,
            row["expected"]["action"].as_str().unwrap(),
            "{} action",
            row["name"].as_str().unwrap()
        );
        assert_eq!(
            actual.dangerous,
            row["expected"]["dangerous"].as_bool().unwrap(),
            "{} dangerous",
            row["name"].as_str().unwrap()
        );
    }
}

fn registry_entries(fixture: &Value) -> Vec<ToolDescriptor> {
    fixture["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| ToolDescriptor {
            name: entry["name"].as_str().unwrap().to_owned(),
            profiles: entry["profiles"]
                .as_array()
                .unwrap()
                .iter()
                .map(|profile| profile.as_str().unwrap().to_owned())
                .collect(),
            capabilities: entry.get("capabilities").map(|capabilities| {
                capabilities
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|capability| capability.as_str().unwrap().to_owned())
                    .collect()
            }),
            read_only: entry.get("readOnly").and_then(Value::as_bool),
            permission_danger: entry["permission"]["danger"].as_str().unwrap().to_owned(),
        })
        .collect()
}

#[test]
fn task_state_decisions_match_typescript() {
    let fixture = fixture("task-state.json");
    for row in fixture["toolStartedInvalidatesEvidence"]
        .as_array()
        .unwrap()
    {
        assert_eq!(
            harness_tool_started_invalidates_evidence(
                &string_list(&row["capabilities"]),
                row.get("toolName").and_then(|tool_name| tool_name.as_str()),
                row.get("args"),
            ),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
}

#[test]
fn tool_registry_decisions_match_typescript() {
    let fixture = fixture("tool-registry.json");
    let entries = registry_entries(&fixture);
    for row in fixture["resolveActiveTools"].as_array().unwrap() {
        let strings = |key: &str| {
            row[key]
                .as_array()
                .unwrap()
                .iter()
                .map(|value| value.as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            resolve_active_tools(
                &entries,
                row["profile"].as_str().unwrap(),
                &strings("enable"),
                &strings("disable"),
            ),
            strings("expected"),
            "{}",
            row["name"].as_str().unwrap()
        );
    }
    for row in fixture["capabilitiesFor"].as_array().unwrap() {
        let expected = row["expected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        assert_eq!(
            capabilities_for(&entries, row["tool"].as_str().unwrap()),
            expected,
            "{}",
            row["name"].as_str().unwrap()
        );
    }
    for row in fixture["isReadOnlySafe"].as_array().unwrap() {
        assert_eq!(
            is_read_only_safe(&entries, row["tool"].as_str().unwrap()),
            row["expected"].as_bool().unwrap(),
            "{}",
            row["name"].as_str().unwrap()
        );
    }
    for row in fixture["matchesSelector"].as_array().unwrap() {
        assert_eq!(
            matches_selector(
                &entries,
                row["tool"].as_str().unwrap(),
                row["selector"].as_str().unwrap(),
            ),
            row["expected"].as_bool().unwrap(),
            "{}",
            row["name"].as_str().unwrap()
        );
    }
}

fn optional_strings(value: Option<&Value>) -> Option<Vec<String>> {
    value.map(|values| {
        values
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap().to_owned())
            .collect()
    })
}

fn active_tool_facts(row: &Value) -> ActiveToolResolutionFacts {
    let facts = &row["facts"];
    ActiveToolResolutionFacts {
        parent_session: facts["parentSession"].as_bool().unwrap(),
        subagent_role: facts
            .get("subagentRole")
            .and_then(Value::as_str)
            .map(str::to_owned),
        subagent_tools: optional_strings(facts.get("subagentTools")),
        subagent_disallowed_tools: optional_strings(facts.get("subagentDisallowedTools"))
            .unwrap_or_default(),
        allowlisted_mcp_names: optional_strings(facts.get("allowlistedMcpNames"))
            .unwrap_or_default(),
        turn_tool_filter_enabled: facts["turnToolFilterEnabled"].as_bool().unwrap(),
        goal_tools_active: facts["goalToolsActive"].as_bool().unwrap(),
        subagent_read_only: facts["subagentReadOnly"].as_bool().unwrap(),
    }
}

#[test]
fn active_tool_resolution_matches_typescript() {
    let fixture = fixture("active-tool-resolution.json");
    let entries = registry_entries(&fixture);
    for row in fixture["resolveActiveToolNames"].as_array().unwrap() {
        let expected = row["expected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        assert_eq!(
            resolve_active_tool_names(
                &entries,
                row["profile"].as_str().unwrap(),
                &active_tool_facts(row),
            ),
            expected,
            "{}",
            row["name"].as_str().unwrap()
        );
    }
}

fn string_list(value: &Value) -> Vec<String> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry.as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn prompt_queue_ledger_matches_typescript() {
    let fixture = fixture("prompt-queue.json");
    for scenario in fixture["scenarios"].as_array().unwrap() {
        let scenario_name = scenario["name"].as_str().unwrap();
        let notifications = Rc::new(RefCell::new(Vec::<Vec<String>>::new()));
        let sink = Rc::clone(&notifications);
        let mut ledger = PromptQueueLedger::<String, String, _>::new(move |items| {
            sink.borrow_mut()
                .push(items.into_iter().map(|item| item.id).collect());
        });
        let mut held = Vec::<String>::new();
        for (index, operation) in scenario["operations"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
        {
            let label = format!(
                "{scenario_name} operation {index} ({})",
                operation["op"].as_str().unwrap()
            );
            match operation["op"].as_str().unwrap() {
                "add" => {
                    let item = QueuedPromptItem {
                        id: operation["id"].as_str().unwrap().to_owned(),
                        delivery: operation["delivery"].as_str().unwrap().to_owned(),
                        text: operation["text"].as_str().unwrap().to_owned(),
                        image_count: operation["imageCount"].as_u64().unwrap() as u32,
                    };
                    let actual =
                        ledger.add(item, operation["payload"].as_str().unwrap().to_owned());
                    if let Some(expected) = operation.get("expectError") {
                        assert_eq!(
                            actual.err(),
                            Some(expected.as_str().unwrap().to_owned()),
                            "{label}"
                        );
                    } else {
                        assert!(actual.is_ok(), "{label}: {actual:?}");
                    }
                }
                "beginCapture" => {
                    assert!(
                        ledger.begin_capture(operation["id"].as_str().unwrap()),
                        "{label}"
                    );
                }
                "endCapture" => {
                    assert!(
                        ledger.end_capture(operation["id"].as_str().unwrap()),
                        "{label}"
                    );
                }
                "capture" => {
                    let message = operation["message"].as_str().unwrap().to_owned();
                    let captured =
                        ledger.capture(operation["delivery"].as_str().unwrap(), message.clone());
                    if captured {
                        held.push(message);
                    }
                    assert_eq!(
                        captured,
                        operation["expected"].as_bool().unwrap(),
                        "{label}"
                    );
                }
                "externalRemove" => {
                    let position = held
                        .iter()
                        .position(|message| message == operation["message"].as_str().unwrap())
                        .unwrap_or_else(|| panic!("{label}: message is not held"));
                    held.remove(position);
                }
                "remove" => {
                    let removed = ledger.remove_with(operation["id"].as_str().unwrap(), |entry| {
                        let Some(message) = entry.message.as_ref() else {
                            return false;
                        };
                        let Some(position) = held.iter().position(|held| held == message) else {
                            return false;
                        };
                        held.remove(position);
                        true
                    });
                    assert_eq!(removed, operation["expected"].as_bool().unwrap(), "{label}");
                }
                "consume" => {
                    let message = operation["message"].as_str().unwrap().to_owned();
                    let actual = ledger.consume(
                        operation
                            .get("role")
                            .and_then(Value::as_str)
                            .unwrap_or("user"),
                        &message,
                    );
                    assert_eq!(actual.as_deref(), operation["expected"].as_str(), "{label}");
                }
                "reconcile" => ledger.reconcile(|message| held.iter().any(|held| held == message)),
                "drain" => {
                    assert_eq!(
                        ledger.drain(),
                        string_list(&operation["expected"]),
                        "{label}"
                    );
                }
                "clear" => {
                    assert_eq!(
                        ledger.clear(),
                        operation["expected"].as_bool().unwrap(),
                        "{label}"
                    );
                }
                "drop" => {
                    assert_eq!(
                        ledger.drop_id(operation["id"].as_str().unwrap()),
                        operation["expected"].as_bool().unwrap(),
                        "{label}"
                    );
                }
                "expectItems" => {
                    let actual = ledger
                        .items()
                        .into_iter()
                        .map(|item| item.id)
                        .collect::<Vec<_>>();
                    assert_eq!(actual, string_list(&operation["expected"]), "{label}");
                }
                operation_name => panic!("unknown prompt queue fixture operation {operation_name}"),
            }
        }
        let expected_notifications = scenario["notifications"]
            .as_array()
            .unwrap()
            .iter()
            .map(string_list)
            .collect::<Vec<_>>();
        assert_eq!(
            *notifications.borrow(),
            expected_notifications,
            "{scenario_name}"
        );
    }
}

#[test]
fn orphan_reconciliation_gates_match_typescript() {
    let fixture = fixture("orphan-reconciliation.json");
    for row in fixture["mayReconcile"].as_array().unwrap() {
        let facts = &row["facts"];
        assert_eq!(
            may_reconcile_orphaned_runs(OrphanReconciliationFacts {
                plan_build_reserved: facts["planBuildReserved"].as_bool().unwrap(),
                preflight_reserved: facts["preflightReserved"].as_bool().unwrap(),
                is_streaming: facts
                    .get("isStreaming")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                is_compacting: facts
                    .get("isCompacting")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            }),
            row["expected"].as_bool().unwrap(),
            "{}",
            row["name"].as_str().unwrap()
        );
    }
    for row in fixture["settleIdle"].as_array().unwrap() {
        let facts = &row["facts"];
        assert_eq!(
            should_settle_session_idle_after_orphan_closure(&OrphanIdleSettlementFacts {
                has_output_tracker: facts["hasOutputTracker"].as_bool().unwrap(),
                is_streaming: facts
                    .get("isStreaming")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                is_compacting: facts
                    .get("isCompacting")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                persisted_status: facts
                    .get("persistedStatus")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                open_run_count: facts["openRunCount"].as_u64().unwrap() as usize,
            }),
            row["expected"].as_bool().unwrap(),
            "{}",
            row["name"].as_str().unwrap()
        );
    }
}

#[test]
fn turn_continuation_gates_match_typescript() {
    let fixture = fixture("turn-continuation.json");
    for row in fixture["thresholdCompaction"].as_array().unwrap() {
        let compact = row.get("compact");
        assert_eq!(
            should_continue_after_threshold_compaction(
                row["stillRunning"].as_bool().unwrap(),
                row["cwdMoved"].as_bool().unwrap(),
                compact.is_some(),
                compact
                    .and_then(|value| value.get("reason"))
                    .and_then(Value::as_str),
                compact
                    .and_then(|value| value.get("willRetry"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                compact
                    .and_then(|value| value.get("aborted"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                row["thresholdContinues"].as_u64().unwrap() as u32,
            ),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
    for row in fixture["postPromptAdmission"].as_array().unwrap() {
        assert_eq!(
            should_admit_post_prompt_continuation(
                row.get("settledStatus").and_then(Value::as_str),
                row["hasVisibleOutput"].as_bool().unwrap(),
                row.get("turnError").and_then(Value::as_str),
                row["cancelling"].as_bool().unwrap(),
                row["continuationStarted"].as_bool().unwrap(),
                row["cwdMoved"].as_bool().unwrap(),
            ),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
    for row in fixture["firstQaTodoAdmission"].as_array().unwrap() {
        let actual = first_qa_todo_continuation_admission(
            row["todoDecisionAction"].as_str().unwrap(),
            row["hasQueuedInput"].as_bool().unwrap(),
            row["continuationAttempt"].as_u64().unwrap() as u32,
            row["eligibleScriptCount"].as_u64().unwrap() as usize,
            row["qaRequired"].as_bool().unwrap(),
            row["qaStatus"].as_str().unwrap(),
            row.get("adaptiveAction").and_then(Value::as_str),
        );
        let expected = &row["expected"];
        let expected_reason = expected.get("reasonCode").and_then(Value::as_str);
        let matches = actual.qa_needs_continuation
            == expected["qaNeedsContinuation"].as_bool().unwrap()
            && actual.start_continuation == expected["startContinuation"].as_bool().unwrap()
            && actual.reason_code == expected_reason;
        assert!(matches, "{row}: {actual:?}");
    }
}

#[test]
fn turn_lane_admission_matches_typescript() {
    let fixture = fixture("turn-lane.json");
    for row in fixture["turnLaneAdmission"].as_array().unwrap() {
        let facts = &row["facts"];
        let expected = match row["expected"].as_str().unwrap() {
            "immediate" => TurnLaneAdmission::Immediate,
            "wait" => TurnLaneAdmission::Wait,
            "start" => TurnLaneAdmission::Start,
            value => panic!("unknown admission {value}"),
        };
        assert_eq!(
            turn_lane_admission(&TurnLaneAdmissionFacts {
                exclusive_start: facts["exclusiveStart"].as_bool().unwrap(),
                is_streaming: facts["isStreaming"].as_bool().unwrap(),
                delivery: facts["delivery"].as_str().unwrap().to_owned(),
                has_output_tracker: facts["hasOutputTracker"].as_bool().unwrap(),
                lane_waiting: facts["laneWaiting"].as_u64().unwrap() as usize,
                lane_holders: facts["laneHolders"].as_u64().unwrap() as usize,
                preflight_reserved: facts["preflightReserved"].as_bool().unwrap(),
            }),
            expected,
            "{}",
            row["name"].as_str().unwrap()
        );
    }

    for row in fixture["turnLaneBegin"].as_array().unwrap() {
        let lane = row.get("lane").map(|lane| TurnLaneCounters {
            holders: lane["holders"].as_u64().unwrap() as usize,
            waiting: lane["waiting"].as_u64().unwrap() as usize,
        });
        let admission = match row["admission"].as_str().unwrap() {
            "immediate" => TurnLaneAdmission::Immediate,
            "wait" => TurnLaneAdmission::Wait,
            "start" => TurnLaneAdmission::Start,
            value => panic!("unknown admission {value}"),
        };
        let expected_action = match row["expected"]["action"].as_str().unwrap() {
            "join-immediate" => TurnLaneBeginAction::JoinImmediate,
            "start-now" => TurnLaneBeginAction::StartNow,
            "wait-for-previous" => TurnLaneBeginAction::WaitForPrevious,
            value => panic!("unknown begin action {value}"),
        };
        let expected_lane = row["expected"].get("lane").map(|lane| TurnLaneCounters {
            holders: lane["holders"].as_u64().unwrap() as usize,
            waiting: lane["waiting"].as_u64().unwrap() as usize,
        });
        let actual = turn_lane_begin(lane, admission);
        assert_eq!(
            actual.action,
            expected_action,
            "{}",
            row["name"].as_str().unwrap()
        );
        assert_eq!(
            actual.lane,
            expected_lane,
            "{}",
            row["name"].as_str().unwrap()
        );
    }

    for row in fixture["turnLaneWaitingFinished"].as_array().unwrap() {
        let lane = TurnLaneCounters {
            holders: row["lane"]["holders"].as_u64().unwrap() as usize,
            waiting: row["lane"]["waiting"].as_u64().unwrap() as usize,
        };
        let expected = TurnLaneCounters {
            holders: row["expected"]["holders"].as_u64().unwrap() as usize,
            waiting: row["expected"]["waiting"].as_u64().unwrap() as usize,
        };
        assert_eq!(
            turn_lane_waiting_finished(lane),
            expected,
            "{}",
            row["name"].as_str().unwrap()
        );
    }

    for row in fixture["turnLaneFinish"].as_array().unwrap() {
        let lane = TurnLaneCounters {
            holders: row["lane"]["holders"].as_u64().unwrap() as usize,
            waiting: row["lane"]["waiting"].as_u64().unwrap() as usize,
        };
        let expected_lane = TurnLaneCounters {
            holders: row["expected"]["lane"]["holders"].as_u64().unwrap() as usize,
            waiting: row["expected"]["lane"]["waiting"].as_u64().unwrap() as usize,
        };
        let actual = turn_lane_finish(lane, row["sameEntry"].as_bool().unwrap());
        assert_eq!(
            actual.lane,
            expected_lane,
            "{}",
            row["name"].as_str().unwrap()
        );
        assert_eq!(
            actual.remove,
            row["expected"]["remove"].as_bool().unwrap(),
            "{}",
            row["name"].as_str().unwrap()
        );
    }
}

#[test]
fn run_cancellation_decisions_match_typescript() {
    let fixture = fixture("run-cancellation.json");
    for row in fixture["cancellationRequested"].as_array().unwrap() {
        let calls = Cell::new(0usize);
        let persisted = row
            .get("persistedStatus")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let actual = is_run_cancellation_requested(row["cancelling"].as_bool().unwrap(), || {
            calls.set(calls.get() + 1);
            persisted.clone()
        });
        assert_eq!(actual, row["expected"].as_bool().unwrap(), "{row}");
        assert_eq!(
            calls.get(),
            row["persistedCalls"].as_u64().unwrap() as usize,
            "{row}"
        );
    }
    for row in fixture["resolveRunFailure"].as_array().unwrap() {
        let expected = match row["expected"].as_str().unwrap() {
            "missing" => RunFailureResolution::Missing,
            "cancelled" => RunFailureResolution::Cancelled,
            "failed" => RunFailureResolution::Failed,
            value => panic!("unknown resolution {value}"),
        };
        assert_eq!(
            resolve_run_failure(
                row["runExists"].as_bool().unwrap(),
                row.get("persistedStatus").and_then(Value::as_str),
                row["cancelling"].as_bool().unwrap(),
            ),
            expected,
            "{row}"
        );
    }
    for row in fixture["cleanupAfterAbort"].as_array().unwrap() {
        let calls = Cell::new(0usize);
        let persisted = row
            .get("persistedStatus")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let actual = should_cleanup_run_processes_after_abort(
            row["hasActiveRun"].as_bool().unwrap(),
            row["runtimeWasLoaded"].as_bool().unwrap(),
            || {
                calls.set(calls.get() + 1);
                persisted.clone()
            },
        );
        assert_eq!(actual, row["expected"].as_bool().unwrap(), "{row}");
        assert_eq!(
            calls.get(),
            row["persistedCalls"].as_u64().unwrap() as usize,
            "{row}"
        );
    }
    for row in fixture["markIdle"].as_array().unwrap() {
        assert_eq!(
            should_mark_session_idle_after_turn(row.get("persistedStatus").and_then(Value::as_str)),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
}

#[test]
fn turn_activity_decisions_match_typescript() {
    let fixture = fixture("turn-activity.json");
    for row in fixture["compactionPre"].as_array().unwrap() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let mut reads = compaction_reads(row, Rc::clone(&order));
        assert_eq!(
            compaction_pre_admission_blocked(&mut reads),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
        assert_eq!(*order.borrow(), expected_order(row), "{row}");
    }
    for row in fixture["compactionPost"].as_array().unwrap() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let mut reads = compaction_reads(row, Rc::clone(&order));
        assert_eq!(
            compaction_post_resume_blocked(&mut reads),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
        assert_eq!(*order.borrow(), expected_order(row), "{row}");
    }
    for row in fixture["activeTurns"].as_array().unwrap() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let mut reads = active_turn_reads(row, Rc::clone(&order));
        assert_eq!(
            has_active_turn_work(&mut reads),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
        assert_eq!(*order.borrow(), expected_order(row), "{row}");
    }
    for row in fixture["projectMemory"].as_array().unwrap() {
        assert_eq!(
            should_record_project_memory_compaction(
                row["aborted"].as_bool().unwrap(),
                row["willRetry"].as_bool().unwrap(),
                row["failed"].as_bool().unwrap(),
            ),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
}

#[test]
fn turn_boundary_decisions_match_typescript() {
    let fixture = fixture("turn-boundary.json");
    for row in fixture["preflight"].as_array().unwrap() {
        assert_eq!(
            should_reserve_prompt_preflight(
                row["isStreaming"].as_bool().unwrap(),
                row["delivery"].as_str().unwrap(),
                row["hasOutputTracker"].as_bool().unwrap(),
            ),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
    for row in fixture["streamingAdmission"].as_array().unwrap() {
        let expected = match row["expected"].as_str().unwrap() {
            "join" => StreamingTurnAdmission::Join,
            "join-as-follow-up" => StreamingTurnAdmission::JoinAsFollowUp,
            "new-run" => StreamingTurnAdmission::NewRun,
            value => panic!("unknown admission {value}"),
        };
        assert_eq!(
            streaming_turn_admission(
                row["hasPlanBuildStart"].as_bool().unwrap(),
                row["delivery"].as_str().unwrap(),
                row["isStreaming"].as_bool().unwrap(),
                row["hasOutputTracker"].as_bool().unwrap(),
            ),
            expected,
            "{row}"
        );
    }
    for row in fixture["postAbort"].as_array().unwrap() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let mut reads = PostAbortOwnershipReads {
            had_active_run: row["hadActiveRun"].as_bool().unwrap(),
            active_run_now_matches: boundary_bool_read(row, "activeRunNowMatches", &order),
            output_tracker_compatible: boundary_bool_read(row, "outputTrackerCompatible", &order),
            no_active_run_now: boundary_bool_read(row, "noActiveRunNow", &order),
            no_output_tracker_now: boundary_bool_read(row, "noOutputTrackerNow", &order),
            persisted_status: boundary_status_read(row, &order),
        };
        assert_eq!(
            session_ownership_after_abort(&mut reads),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
        assert_eq!(*order.borrow(), expected_order(row), "{row}");
    }
    for row in fixture["continuation"].as_array().unwrap() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let queued_order = Rc::clone(&order);
        let mut reads = ContinuationStopReads {
            cancelling: row["cancelling"].as_bool().unwrap(),
            persisted_status: boundary_status_read(row, &order),
            has_queued_input: Box::new(move || {
                queued_order.borrow_mut().push("hasQueuedInput".to_owned());
                row["values"]
                    .get("hasQueuedInput")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
            }),
        };
        assert_eq!(
            should_stop_harness_continuation(&mut reads),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
        assert_eq!(*order.borrow(), expected_order(row), "{row}");
    }
    for row in fixture["intentGate"].as_array().unwrap() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let mut reads = IntentGateOwnershipReads {
            pending_gate_owned: boundary_bool_read(row, "pendingGateOwned", &order),
            preflight_reservation_held: boundary_bool_read(row, "preflightReservationHeld", &order),
            signal_aborted: boundary_bool_read(row, "signalAborted", &order),
            active_run_matches: boundary_bool_read(row, "activeRunMatches", &order),
            persisted_status: boundary_status_read(row, &order),
        };
        assert_eq!(
            intent_gate_still_owns_run(&mut reads),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
        assert_eq!(*order.borrow(), expected_order(row), "{row}");
    }
}

#[test]
fn plan_build_admission_matches_typescript() {
    let fixture = fixture("plan-build-admission.json");
    for row in fixture["planBuildStartBusy"].as_array().unwrap() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let mut reads = PlanBuildStartBusyReads {
            current_run_exists: row["currentRunExists"].as_bool().unwrap(),
            is_retry_run: row["isRetryRun"].as_bool().unwrap(),
            preflight_reserved: boundary_bool_read(row, "preflightReserved", &order),
            pending_intent_gate: boundary_bool_read(row, "pendingIntentGate", &order),
            streaming: boundary_bool_read(row, "streaming", &order),
            compacting: boundary_bool_read(row, "compacting", &order),
            output_tracker_reserved: boundary_bool_read(row, "outputTrackerReserved", &order),
            plan_building: boundary_bool_read(row, "planBuilding", &order),
            persisted_status: boundary_status_read(row, &order),
        };
        assert_eq!(
            plan_build_start_busy_blocked(&mut reads),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
        assert_eq!(*order.borrow(), expected_order(row), "{row}");
    }
}

#[test]
fn plan_build_finalization_decisions_match_typescript() {
    let fixture = fixture("plan-build-finalization.json");
    for row in fixture["completionStatus"].as_array().unwrap() {
        let actual = plan_build_completion_status(
            row["hasChanges"].as_bool().unwrap(),
            row.get("truncated")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            row.get("fileCount").and_then(Value::as_f64).unwrap_or(0.0),
            &string_list(&row["sourceWritePaths"]),
            &string_list(&row["changedPaths"]),
            row["platform"].as_str().unwrap(),
        );
        let expected = match row["expected"].as_str().unwrap() {
            "built" => PlanBuildCompletionStatus::Built,
            "not_built" => PlanBuildCompletionStatus::NotBuilt,
            value => panic!("unknown completion status {value}"),
        };
        assert_eq!(actual, expected, "{row}");
    }
    for row in fixture["qaAcceptsBuilt"].as_array().unwrap() {
        let qa = row
            .get("qa")
            .filter(|qa| !qa.is_null())
            .map(|qa| PlanBuildQaProof {
                required: qa["required"].as_bool().unwrap(),
                status: qa["status"].as_str().unwrap(),
            });
        assert_eq!(
            plan_build_qa_accepts_built(qa),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
}

#[test]
fn run_finalization_decisions_match_typescript() {
    let fixture = fixture("run-finalization.json");
    for row in fixture["exclusiveStartFailure"].as_array().unwrap() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let status_order = Rc::clone(&order);
        let cancelling_order = Rc::clone(&order);
        let status = row
            .get("persistedStatus")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let cancelling = row
            .get("cancelling")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let actual = resolve_exclusive_start_failure(
            row.get("preserveStartedDeliveryForRetry")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            row["hasStartedRow"].as_bool().unwrap(),
            move || {
                status_order.borrow_mut().push("persistedStatus".to_owned());
                status.clone()
            },
            move || {
                cancelling_order.borrow_mut().push("cancelling".to_owned());
                cancelling
            },
        );
        let expected = match row["expected"].as_str().unwrap() {
            "preserve-started" => ExclusiveStartFailureResolution::PreserveStarted,
            "ignore" => ExclusiveStartFailureResolution::Ignore,
            "cancelled" => ExclusiveStartFailureResolution::Cancelled,
            "failed" => ExclusiveStartFailureResolution::Failed,
            value => panic!("unknown resolution {value}"),
        };
        assert_eq!(actual, expected, "{row}");
        assert_eq!(*order.borrow(), expected_order(row), "{row}");
    }
    for row in fixture["ownership"].as_array().unwrap() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let probe_order = Rc::clone(&order);
        let active = row["activeRunMatches"].as_bool().unwrap();
        assert_eq!(
            active_session_ownership_for_run(row["trackerOwned"].as_bool().unwrap(), move || {
                probe_order.borrow_mut().push("activeRunMatches".to_owned());
                active
            }),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
        assert_eq!(*order.borrow(), expected_order(row), "{row}");
    }
    for row in fixture["intentCancelled"].as_array().unwrap() {
        assert_eq!(
            should_mark_intent_run_cancelled(row.get("persistedStatus").and_then(Value::as_str)),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
    for row in fixture["responseMetadata"].as_array().unwrap() {
        assert_eq!(
            run_response_metadata(
                row["hasReportedUsage"].as_bool().unwrap(),
                &row["tokenUsage"],
                row.get("responseModel"),
            ),
            row["expected"],
            "{row}"
        );
    }
    for row in fixture["deliveryUncertainty"].as_array().unwrap() {
        assert_eq!(
            delivery_assessment_with_uncertainty(
                &row["assessment"],
                row["deliveryUncertain"].as_bool().unwrap(),
            ),
            row["expected"],
            "{row}"
        );
    }
    for row in fixture["terminalPayloads"].as_array().unwrap() {
        let actual = if row["kind"].as_str().unwrap() == "completed" {
            run_completed_event_payload(
                row["sessionId"].as_str().unwrap(),
                row["runId"].as_str().unwrap(),
                &row["delivery"],
                row.get("changes"),
                &row["metadata"],
            )
        } else {
            run_failed_event_payload(
                row["sessionId"].as_str().unwrap(),
                row["runId"].as_str().unwrap(),
                row["message"].as_str().unwrap(),
                &row["metadata"],
            )
        };
        assert_eq!(actual, row["expected"], "{row}");
    }
    for row in fixture["turnEndCapture"].as_array().unwrap() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let probe_order = Rc::clone(&order);
        let run_exists = row["runExists"].as_bool().unwrap();
        assert_eq!(
            should_attempt_turn_end_capture(
                row["hasRunCheckpoint"].as_bool().unwrap(),
                row["turnEndAttempted"].as_bool().unwrap(),
                move || {
                    probe_order.borrow_mut().push("runExists".to_owned());
                    run_exists
                },
            ),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
        assert_eq!(*order.borrow(), expected_order(row), "{row}");
    }
    for row in fixture["settledChangeScope"].as_array().unwrap() {
        assert_eq!(
            settled_run_change_scope(row.get("changes")),
            row["expected"],
            "{row}"
        );
    }
    for row in fixture["qaReemitAfterRestore"].as_array().unwrap() {
        assert_eq!(
            should_reemit_harness_qa_after_restore(
                row.get("latestRestoreRowId").and_then(Value::as_u64),
                row.get("lastQaRestoreRowId").and_then(Value::as_u64),
            ),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
    for row in fixture["terminalOrderPayloads"].as_array().unwrap() {
        let actual = if row["kind"].as_str().unwrap() == "cancelled" {
            run_cancelled_event_payload(
                row["sessionId"].as_str().unwrap(),
                row["runId"].as_str().unwrap(),
                &row["metadata"],
            )
        } else {
            runtime_error_event_payload(
                row["sessionId"].as_str().unwrap(),
                row["message"].as_str().unwrap(),
            )
        };
        assert_eq!(actual, row["expected"], "{row}");
    }
    for row in fixture["terminalOutcome"].as_array().unwrap() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let cancellation_order = Rc::clone(&order);
        let error_order = Rc::clone(&order);
        let cancellation_requested = row
            .get("cancellationRequested")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let turn_error = row
            .get("turnError")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let actual = classify_turn_terminal_outcome(
            row.get("persistedStatus").and_then(Value::as_str),
            move || {
                cancellation_order
                    .borrow_mut()
                    .push("cancellationRequested".to_owned());
                cancellation_requested
            },
            move || {
                error_order.borrow_mut().push("turnError".to_owned());
                turn_error.clone()
            },
            row.get("hasVisibleOutput")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        );
        let expected = row["expected"].clone();
        let matches = match (actual, expected["kind"].as_str().unwrap()) {
            (TurnTerminalOutcome::Cancelled, "cancelled")
            | (TurnTerminalOutcome::Inactive, "inactive")
            | (TurnTerminalOutcome::CompletionCandidate, "completion-candidate")
            | (TurnTerminalOutcome::MissingOutputError, "missing-output-error") => true,
            (TurnTerminalOutcome::ModelError { turn_error }, "model-error") => {
                expected.get("turnError").and_then(Value::as_str) == Some(turn_error.as_str())
            }
            _ => false,
        };
        assert!(matches, "{row}");
        assert_eq!(*order.borrow(), expected_order(row), "{row}");
    }
}

#[test]
fn stream_event_projection_matches_typescript() {
    let fixture = fixture("stream-event-projection.json");
    for row in fixture["buildTurnImages"].as_array().unwrap() {
        assert_eq!(
            serde_json::to_string(&build_turn_images(&row["input"])).unwrap(),
            serde_json::to_string(&row["expected"]).unwrap(),
            "{row}"
        );
    }
    for row in fixture["lastAssistantTurnError"].as_array().unwrap() {
        let empty = Vec::new();
        let messages = row["messages"].as_array().unwrap_or(&empty);
        let actual = last_assistant_turn_error(messages);
        let expected = row["expected"].as_str().map(str::to_owned);
        assert_eq!(actual, expected, "{row}");
    }
    for row in fixture["createContextUsageEvent"].as_array().unwrap() {
        let usage = row.get("usage").filter(|usage| !usage.is_null());
        assert_eq!(
            serde_json::to_string(&create_context_usage_event(
                row["sessionId"].as_str().unwrap(),
                usage,
            ))
            .unwrap(),
            serde_json::to_string(&row["expected"]).unwrap(),
            "{row}"
        );
    }
    for row in fixture["shouldPublishContextUsage"].as_array().unwrap() {
        assert_eq!(
            should_publish_context_usage(row["type"].as_str().unwrap()),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
    for row in fixture["subagentUpdateFromChildEvent"].as_array().unwrap() {
        assert_eq!(
            serde_json::to_string(&subagent_update_from_child_event(
                row["parentSessionId"].as_str().unwrap(),
                &row["event"],
            ))
            .unwrap(),
            serde_json::to_string(&row["expected"]).unwrap(),
            "{row}"
        );
    }
    for row in fixture["shouldPersistSubagentUpdate"].as_array().unwrap() {
        assert_eq!(
            should_persist_subagent_update(row["type"].as_str().unwrap()),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
    for row in fixture["isSubagentBusy"].as_array().unwrap() {
        assert_eq!(
            is_subagent_busy(row["status"].as_str().unwrap()),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
    for row in fixture["escapeContextText"].as_array().unwrap() {
        assert_eq!(
            escape_context_text(row["input"].as_str().unwrap()),
            row["expected"].as_str().unwrap(),
            "{row}"
        );
    }
}

#[test]
fn subagent_prompt_composition_matches_typescript() {
    let fixture = fixture("subagent-prompt.json");
    for row in fixture["composeSubagentPrompt"].as_array().unwrap() {
        let input = &row["input"];
        let subagent = input.get("subagent").map(|subagent| {
            (
                subagent["name"].as_str().unwrap(),
                subagent["body"].as_str().unwrap(),
            )
        });
        assert_eq!(
            compose_subagent_prompt(input["prompt"].as_str().unwrap(), subagent),
            row["expected"].as_str().unwrap(),
            "{row}"
        );
    }
}

#[test]
fn previous_intent_turn_matches_typescript() {
    let fixture = fixture("intent-turn.json");
    for row in fixture["previousIntentTurn"].as_array().unwrap() {
        let prompt = row["previousUserPrompt"].as_str().map(str::to_owned);
        assert_eq!(
            previous_intent_turn(|| prompt.clone(), row["messages"].as_array().unwrap(),),
            row["expected"],
            "{row}"
        );
    }
}

#[test]
fn runtime_support_helpers_match_typescript() {
    let fixture = fixture("runtime-support.json");
    for row in fixture["dedupeToolsByName"].as_array().unwrap() {
        assert_eq!(
            Value::Array(dedupe_tools_by_name(row["input"].as_array().unwrap())),
            row["expected"],
            "{row}"
        );
    }
    for row in fixture["todoContinuationMessage"].as_array().unwrap() {
        let scripts = row["eligibleScripts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|script| script.as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        assert_eq!(
            todo_continuation_message(&scripts, row["includeQA"].as_bool().unwrap()),
            row["expected"].as_str().unwrap(),
            "{row}"
        );
    }
}

#[test]
fn required_check_directives_match_typescript() {
    let fixture = fixture("required-checks.json");
    for row in fixture["requestedCheckKinds"].as_array().unwrap() {
        let message = row["message"].as_str().unwrap();
        assert_eq!(
            requested_check_kinds(message, false),
            row["expected"]
                .as_array()
                .unwrap()
                .iter()
                .map(Value::as_str)
                .collect::<Option<Vec<_>>>()
                .unwrap(),
            "{row}"
        );
        assert_eq!(
            requested_check_kinds(message, true),
            row["expectedProhibited"]
                .as_array()
                .unwrap()
                .iter()
                .map(Value::as_str)
                .collect::<Option<Vec<_>>>()
                .unwrap(),
            "{row}"
        );
    }
    for row in fixture["requiredChecksForRun"].as_array().unwrap() {
        assert_eq!(
            required_checks_for_run(
                row["mode"].as_str(),
                row["message"].as_str().unwrap(),
                if row["plan"].is_null() {
                    None
                } else {
                    Some(&row["plan"])
                },
            ),
            row["expected"]
                .as_array()
                .unwrap()
                .iter()
                .map(|check| check.as_str().unwrap().to_owned())
                .collect::<Vec<_>>(),
            "{row}"
        );
    }
}

#[test]
fn runtime_session_support_matches_typescript() {
    let fixture = fixture("runtime-session-support.json");
    for row in fixture["normalizeWorkspacePathForPlatform"]
        .as_array()
        .unwrap()
    {
        assert_eq!(
            modus_agent_runtime::runtime_session_support::normalize_workspace_path_for_platform(
                row["path"].as_str().unwrap(),
                row["platform"].as_str().unwrap(),
            ),
            row["expected"].as_str().unwrap(),
            "{row}"
        );
    }
    for row in fixture["setSessionThinkingBudget"].as_array().unwrap() {
        let mut session = row["session"].clone();
        modus_agent_runtime::runtime_session_support::set_session_thinking_budget(
            &mut session,
            row["budget"].as_f64(),
        );
        assert_eq!(session, row["expected"], "{row}");
    }
}

#[test]
fn runtime_lifecycle_support_matches_typescript() {
    let fixture = fixture("runtime-lifecycle-support.json");
    for row in fixture["removeRunOutputTrackerIfOwned"].as_array().unwrap() {
        let mut trackers = row["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                (
                    entry["sessionId"].as_str().unwrap().to_owned(),
                    entry["owner"].as_str().unwrap().to_owned(),
                )
            })
            .collect::<std::collections::HashMap<_, _>>();
        let result =
            modus_agent_runtime::runtime_lifecycle_support::remove_run_output_tracker_if_owned(
                &mut trackers,
                row["sessionId"].as_str().unwrap(),
                row["owner"].as_str().unwrap(),
            );
        assert_eq!(result, row["expected"].as_bool().unwrap(), "{row}");
        let entries = trackers
            .iter()
            .map(|(session_id, owner)| serde_json::json!({"sessionId": session_id, "owner": owner}))
            .collect::<Vec<_>>();
        let expected = row["expectedEntries"].as_array().unwrap();
        assert_eq!(entries.len(), expected.len(), "{row}");
        for entry in expected {
            assert_eq!(
                trackers
                    .get(entry["sessionId"].as_str().unwrap())
                    .map(String::as_str),
                entry["owner"].as_str(),
                "{row}"
            );
        }
        drop(entries);
    }
}

#[test]
fn plan_evidence_matches_typescript() {
    let fixture = fixture("plan-evidence.json");
    for row in fixture["planEvidenceFromQA"].as_array().unwrap() {
        let actual = plan_evidence_from_qa(&row["plan"], &row["qa"]);
        let expected = row["expected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                let mut entry = entry.clone();
                if let Some(id) = entry.get("id").and_then(Value::as_str)
                    && let Some(rest) = id.strip_prefix("HASH:")
                {
                    let digest = sha256_hex16(rest);
                    entry["id"] = Value::String(digest);
                }
                entry
            })
            .collect::<Vec<_>>();
        assert_eq!(actual, expected, "{row}");
    }
}

fn sha256_hex16(content: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(content.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>()[..16]
        .to_owned()
}

#[test]
fn trusted_package_script_parsing_matches_typescript() {
    let fixture = fixture("trusted-package-scripts.json");
    for row in fixture["parseTrustedPackageScripts"].as_array().unwrap() {
        assert_eq!(
            parse_trusted_package_scripts(row["content"].as_str().unwrap()),
            if row["expected"].is_null() {
                None
            } else {
                Some(row["expected"].clone())
            },
            "{row}"
        );
    }
}

#[test]
fn conversation_suggestions_match_typescript() {
    let fixture = fixture("conversation-suggestions.json");
    for row in fixture["transcript"].as_array().unwrap() {
        assert_eq!(
            modus_agent_runtime::conversation_suggestions::conversation_transcript_from_events(
                row["events"].as_array().unwrap(),
            ),
            row["expected"].as_array().unwrap().clone(),
            "{row}"
        );
    }
    for row in fixture["prompt"].as_array().unwrap() {
        assert_eq!(
            modus_agent_runtime::conversation_suggestions::build_conversation_suggestions_prompt(
                row["messages"].as_array().unwrap(),
            ),
            row["expected"].as_str().unwrap(),
            "{row}"
        );
    }
    for row in fixture["parse"].as_array().unwrap() {
        assert_eq!(
            modus_agent_runtime::conversation_suggestions::parse_conversation_suggestions(
                row["input"].as_str().unwrap(),
            ),
            if row["expected"].is_null() {
                None
            } else {
                Some(row["expected"].as_array().unwrap().clone())
            },
            "{row}"
        );
    }
}

#[test]
fn assistant_output_projection_matches_typescript() {
    let fixture = fixture("assistant-output.json");
    for row in fixture["assistantOutputFromEventPages"].as_array().unwrap() {
        let pages = row["pages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|page| page.as_array().unwrap().clone())
            .collect::<Vec<_>>();
        assert_eq!(
            modus_agent_runtime::assistant_output::assistant_output_from_event_pages(&pages),
            row["expected"].as_str().map(str::to_owned),
            "{row}"
        );
    }
}

#[test]
fn qa_aborted_projection_matches_typescript() {
    let fixture = fixture("qa-aborted-projection.json");
    for row in fixture["qaEventsWithAbortedToolEnds"].as_array().unwrap() {
        let events = row["events"].as_array().unwrap();
        assert_eq!(
            modus_agent_runtime::qa_aborted_projection::qa_events_with_aborted_tool_ends(
                events,
                row.get("aborted"),
            ),
            row["expected"].as_array().unwrap().clone(),
            "{row}"
        );
    }
}

#[test]
fn project_memory_hints_match_typescript() {
    let fixture = fixture("project-memory-hints.json");
    for row in fixture["projectMemoryHintsForPlatform"].as_array().unwrap() {
        let items = row["items"].as_array().unwrap();
        assert_eq!(
            modus_agent_runtime::project_memory_hints::project_memory_hints_for_platform(
                Some(items),
                row["cwd"].as_str().unwrap(),
                row["platform"].as_str().unwrap(),
                row["processCwd"].as_str().unwrap(),
            ),
            row["expected"],
            "{row}"
        );
    }
}

#[test]
fn text_projection_matches_typescript() {
    let fixture = fixture("text-projection.json");
    for row in fixture["shouldReplaceSessionTitle"].as_array().unwrap() {
        assert_eq!(
            modus_agent_runtime::session_title::should_replace_session_title(row["title"].as_str()),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
    for row in fixture["deriveSessionTitle"].as_array().unwrap() {
        assert_eq!(
            modus_agent_runtime::session_title::derive_session_title(
                row["prompt"].as_str().unwrap()
            ),
            row["expected"].as_str().unwrap(),
            "{row}"
        );
    }
    for row in fixture["capOracleDigest"].as_array().unwrap() {
        assert_eq!(
            modus_agent_runtime::oracle_findings::cap_oracle_digest(
                row.get("text"),
                row["maxBytes"].as_u64().map(|value| value as usize),
            ),
            row["expected"].as_str().unwrap(),
            "{row}"
        );
    }
    for row in fixture["escapeOracleDigestForEnvelope"].as_array().unwrap() {
        assert_eq!(
            modus_agent_runtime::oracle_findings::escape_oracle_digest_for_envelope(
                row["digest"].as_str().unwrap()
            ),
            row["expected"].as_str().unwrap(),
            "{row}"
        );
    }
    for row in fixture["formatOracleFindingsEnvelope"].as_array().unwrap() {
        assert_eq!(
            modus_agent_runtime::oracle_findings::format_oracle_findings_envelope(
                row["digest"].as_str().unwrap()
            ),
            row["expected"].as_str().map(str::to_owned),
            "{row}"
        );
    }
}

#[test]
fn delivery_completion_matches_typescript() {
    let fixture = fixture("delivery-completion.json");
    for row in fixture["evaluateTodoContinuation"].as_array().unwrap() {
        assert_eq!(
            modus_agent_runtime::delivery_completion::evaluate_todo_continuation(&row["input"]),
            row["expected"],
            "{row}"
        );
    }
    for row in fixture["assessDeliveryAcceptance"].as_array().unwrap() {
        assert_eq!(
            modus_agent_runtime::delivery_completion::assess_delivery_acceptance(&row["input"]),
            row["expected"],
            "{row}"
        );
    }
}

#[test]
fn qa_revision_binding_matches_typescript() {
    let fixture = fixture("qa-revision-binding.json");
    for row in fixture["bindRunQAtoWorkspaceRevision"].as_array().unwrap() {
        let events = row["events"].as_array().unwrap();
        assert_eq!(
            modus_agent_runtime::qa_revision_binding::bind_run_qa_to_workspace_revision(
                &row["result"],
                events,
                row["workspaceRevision"].as_str(),
            ),
            row["expected"],
            "{row}"
        );
    }
}

#[test]
fn qa_scope_matches_typescript() {
    let fixture = fixture("qa-scope.json");
    for row in fixture["coversChangedPaths"].as_array().unwrap() {
        let event_paths = row["eventPaths"].as_array().map(|paths| {
            paths
                .iter()
                .map(|path| path.as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        });
        let changed = row["changedPaths"]
            .as_array()
            .unwrap()
            .iter()
            .map(|path| path.as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        assert_eq!(
            modus_agent_runtime::qa_scope::covers_changed_paths(
                event_paths.as_deref(),
                &changed,
                row["fullProject"].as_bool(),
            ),
            row["expected"].as_bool().unwrap(),
            "{row}"
        );
    }
    for row in fixture["evidencePaths"].as_array().unwrap() {
        let event_paths = row["eventPaths"].as_array().map(|paths| {
            paths
                .iter()
                .map(|path| path.as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        });
        let expected = row["expected"].as_array().map(|paths| {
            paths
                .iter()
                .map(|path| path.as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        });
        assert_eq!(
            modus_agent_runtime::qa_scope::evidence_paths(event_paths.as_deref()),
            expected,
            "{row}"
        );
    }
}

#[test]
fn reverse_runtime_contract_matches_shared_fixtures() {
    let fixture = fixture("reverse-runtime-contract.json");
    for row in fixture["requests"].as_array().unwrap() {
        let operation = RuntimeOperation::parse(row["operation"].as_str().unwrap()).unwrap();
        let request = runtime_request(operation, row["params"].clone()).unwrap();
        assert_eq!(
            serde_json::to_value(request).unwrap(),
            serde_json::json!({
                "operation": row["operation"].clone(),
                "params": row["params"].clone(),
            }),
            "{}",
            row["name"]
        );
        let wire = serde_json::json!({
            "operation": row["operation"].clone(),
            "params": row["params"].clone(),
        });
        assert_eq!(
            parse_runtime_request(&wire).unwrap(),
            runtime_request(operation, row["params"].clone()).unwrap(),
            "{} round trip",
            row["name"]
        );
    }
    for row in fixture["invalidRequests"].as_array().unwrap() {
        assert_eq!(
            parse_runtime_request(&row["input"]).unwrap_err().code(),
            row["error"].as_str().unwrap(),
            "{}",
            row["name"]
        );
    }

    for row in fixture["operationResults"].as_array().unwrap() {
        let operation = RuntimeOperation::parse(row["operation"].as_str().unwrap()).unwrap();
        assert!(
            validate_operation_result(operation, &row["value"]).is_ok(),
            "{}",
            row["name"]
        );
    }
    for row in fixture["invalidOperationResults"].as_array().unwrap() {
        let operation = RuntimeOperation::parse(row["operation"].as_str().unwrap()).unwrap();
        assert_eq!(
            validate_operation_result(operation, &row["value"])
                .unwrap_err()
                .code(),
            row["error"].as_str().unwrap(),
            "{}",
            row["name"]
        );
    }
    for row in fixture["events"].as_array().unwrap() {
        let event = parse_runtime_event(&row["input"]).unwrap();
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            row["input"],
            "{}",
            row["name"]
        );
    }
    for row in fixture["invalidEvents"].as_array().unwrap() {
        assert_eq!(
            parse_runtime_event(&row["input"]).unwrap_err().code(),
            row["error"].as_str().unwrap(),
            "{}",
            row["name"]
        );
    }
    for row in fixture["automationEnvelopes"].as_array().unwrap() {
        let operation = RuntimeOperation::parse(row["operation"].as_str().unwrap()).unwrap();
        let actual =
            automation_runtime_request(operation, &row["correlation"], &row["params"]).unwrap();
        assert_eq!(actual, row["expected"], "{}", row["name"]);
        assert_eq!(
            parse_automation_runtime_request(&actual).unwrap(),
            actual,
            "{} round trip",
            row["name"]
        );
    }
    for row in fixture["invalidAutomationEnvelopes"].as_array().unwrap() {
        let actual = if row["mode"].as_str().unwrap() == "parse" {
            parse_automation_runtime_request(&row["input"]).unwrap_err()
        } else {
            let operation = RuntimeOperation::parse(row["operation"].as_str().unwrap()).unwrap();
            automation_runtime_request(operation, &row["correlation"], &row["params"]).unwrap_err()
        };
        assert_eq!(
            actual.code(),
            row["error"].as_str().unwrap(),
            "{}",
            row["name"]
        );
    }
}

fn policy_from_fixture(value: &Value) -> CompactionPolicy {
    CompactionPolicy {
        model_id: value["modelId"].as_str().unwrap().to_owned(),
        context_window: value["contextWindow"].as_f64().unwrap(),
        output_reserve: value["outputReserve"].as_f64().unwrap(),
        headroom: value["headroom"].as_f64().unwrap(),
        threshold_ratio: value["thresholdRatio"].as_f64().unwrap(),
        target_ratio_after_prune: value["targetRatioAfterPrune"].as_f64().unwrap(),
        preserve_categories: value["preserveCategories"]
            .as_array()
            .unwrap()
            .iter()
            .map(|category| category.as_str().unwrap().to_owned())
            .collect(),
    }
}

fn assert_json_string(actual: &Value, expected: &Value, label: &str) {
    assert_eq!(
        serde_json::to_string(actual).unwrap(),
        serde_json::to_string(expected).unwrap(),
        "{label}"
    );
}

#[test]
fn turn_token_budget_matches_typescript() {
    let fixture = fixture("turn-token-budget.json");

    for row in fixture["compactionPolicy"].as_array().unwrap() {
        let actual = compaction_policy_value(&get_compaction_policy(
            row.get("modelId").and_then(Value::as_str),
            row.get("contextWindow").and_then(Value::as_f64),
        ));
        assert_json_string(&actual, &row["expected"], row["name"].as_str().unwrap());
    }

    for row in fixture["compactionMetrics"].as_array().unwrap() {
        let policy = policy_from_fixture(&row["policy"]);
        let actual = compaction_metrics_value(&calculate_compaction_metrics(
            &policy,
            row["currentTokens"].as_f64().unwrap(),
        ));
        assert_json_string(&actual, &row["expected"], row["name"].as_str().unwrap());
    }

    for row in fixture["rulesBlocks"].as_array().unwrap() {
        let actual = Value::Array(
            rules_blocks_from_system_prompt(row["systemPrompt"].as_str().unwrap())
                .into_iter()
                .map(Value::String)
                .collect(),
        );
        assert_eq!(actual, row["expected"], "{}", row["name"]);
    }

    for row in fixture["projectMemoryBlocks"].as_array().unwrap() {
        let actual = Value::Array(
            project_memory_blocks_from_messages(row["messages"].as_array().unwrap())
                .into_iter()
                .map(Value::String)
                .collect(),
        );
        assert_eq!(actual, row["expected"], "{}", row["name"]);
    }

    for row in fixture["piMessageTokens"].as_array().unwrap() {
        assert_eq!(
            estimate_pi_message_tokens(&row["message"]) as f64,
            row["expected"].as_f64().unwrap(),
            "{}",
            row["name"]
        );
    }

    for row in fixture["remainingMemoryBudget"].as_array().unwrap() {
        assert_eq!(
            remaining_memory_token_budget(
                row["estimate"]["compactionThresholdTokens"]
                    .as_f64()
                    .unwrap(),
                row["estimate"]["totalTokens"].as_f64().unwrap(),
                row["requestedMemoryBudgetTokens"].as_f64().unwrap(),
            ),
            row["expected"].as_f64().unwrap(),
            "{}",
            row["name"]
        );
    }

    for row in fixture["estimateTurnTokenBudget"].as_array().unwrap() {
        let actual = estimate_turn_token_budget(&row["input"]);
        assert_json_string(&actual, &row["expected"], row["name"].as_str().unwrap());
    }
}

fn tagged_f64(value: &Value) -> f64 {
    if let Some(tag) = value.get("$number").and_then(Value::as_str) {
        return match tag {
            "NaN" => f64::NAN,
            "Infinity" => f64::INFINITY,
            "-Infinity" => f64::NEG_INFINITY,
            "-0" => -0.0,
            other => panic!("unknown number tag {other}"),
        };
    }
    value.as_f64().unwrap()
}

fn tagged_optional_f64(value: Option<&Value>) -> Option<f64> {
    match value {
        None | Some(Value::Null) => None,
        Some(value) => Some(tagged_f64(value)),
    }
}

fn preserved_evidence(value: &Value) -> PreservedEvidence {
    PreservedEvidence {
        id: value["id"].as_str().unwrap_or_default().to_owned(),
        category: value["category"].as_str().unwrap_or_default().to_owned(),
        timestamp: tagged_f64(&value["timestamp"]),
        summary: value["summary"].as_str().unwrap_or_default().to_owned(),
        details: value.get("details").and_then(Value::as_object).cloned(),
        tags: value.get("tags").and_then(Value::as_array).map(|tags| {
            tags.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        }),
    }
}

fn evidence_custom_rules(value: &Value) -> Option<HashMap<String, EvidencePreservationRule>> {
    if value.is_null() {
        return None;
    }
    Some(
        value
            .as_object()
            .unwrap()
            .iter()
            .map(|(category, rule)| {
                (
                    category.clone(),
                    EvidencePreservationRule {
                        preserve_all: rule["preserveAll"].as_bool().unwrap_or(false),
                        max_count: tagged_optional_f64(rule.get("maxCount")),
                    },
                )
            })
            .collect(),
    )
}

#[test]
fn compaction_preservation_matches_typescript() {
    let fixture = fixture("compaction-preservation.json");
    for row in fixture["evidenceFilterCases"].as_array().unwrap() {
        let items = row["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(preserved_evidence)
            .collect::<Vec<_>>();
        let allowed_categories = if row["allowedCategories"].is_null() {
            None
        } else {
            Some(string_array(&row["allowedCategories"]))
        };
        let custom_rules = evidence_custom_rules(&row["customRules"]);
        let actual =
            filter_preserved_evidence(&items, allowed_categories.as_deref(), custom_rules.as_ref());
        let actual_ids = actual
            .iter()
            .map(|item| item.id.as_str())
            .collect::<Vec<_>>();
        let expected_ids = row["expectedIds"]
            .as_array()
            .unwrap()
            .iter()
            .map(Value::as_str)
            .map(Option::unwrap)
            .collect::<Vec<_>>();
        assert_eq!(actual_ids, expected_ids, "{}", row["name"]);
    }

    for row in fixture["evidenceFormatCases"].as_array().unwrap() {
        let evidence = row["evidence"]
            .as_array()
            .unwrap()
            .iter()
            .map(preserved_evidence)
            .collect::<Vec<_>>();
        assert_eq!(
            format_preserved_evidence_markdown(&evidence),
            row["expected"].as_str().unwrap(),
            "{}",
            row["name"]
        );
    }

    for row in fixture["preservationCases"].as_array().unwrap() {
        assert_eq!(
            build_preservation_markdown(&row["input"]),
            row["expectedMarkdown"].as_str().unwrap(),
            "{} markdown",
            row["name"]
        );
        assert_eq!(
            append_preservation_to_summary(row["nativeSummary"].as_str().unwrap(), &row["input"],),
            row["expectedAppended"].as_str().unwrap(),
            "{} appended",
            row["name"]
        );
    }
}

fn project_impact_input(value: &Value) -> ProjectModelImpactInput {
    ProjectModelImpactInput {
        revision: value
            .get("revision")
            .and_then(Value::as_str)
            .map(str::to_owned),
        changed_paths: value
            .get("changedPaths")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect(),
        codegraph_hit_paths: value
            .get("codegraphHits")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|hit| hit.get("path"))
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect(),
        plan_criterion_count: value
            .get("planCriterionCount")
            .map(tagged_f64)
            .unwrap_or(0.0),
        verified_memory_count: value
            .get("verifiedMemoryCount")
            .map(tagged_f64)
            .unwrap_or(0.0),
    }
}

#[test]
fn project_model_impact_matches_typescript() {
    let fixture = fixture("project-model-impact.json");
    for row in fixture["impactCases"].as_array().unwrap() {
        let actual = estimate_project_impact(&project_impact_input(&row["input"])).to_json();
        assert_eq!(actual, row["expected"], "{}", row["name"]);
    }
}

fn string_array(value: &Value) -> Vec<String> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item.as_str().unwrap().to_owned())
        .collect()
}

fn context_candidate(value: &Value) -> ContextUncertaintyCandidate {
    ContextUncertaintyCandidate {
        id: value["id"].as_str().unwrap().to_owned(),
        source_id: value["sourceId"].as_str().unwrap().to_owned(),
        trust: value["trust"].as_str().unwrap().to_owned(),
        estimated_tokens: tagged_f64(&value["estimatedTokens"]),
        addresses_criterion_ids: string_array(&value["addressesCriterionIds"]),
        addresses_open_question_ids: string_array(&value["addressesOpenQuestionIds"]),
        freshness_score: tagged_f64(&value["freshnessScore"]),
        relevance_score: tagged_f64(&value["relevanceScore"]),
    }
}

fn context_score(value: &Value) -> ContextUncertaintyScore {
    ContextUncertaintyScore {
        id: value["id"].as_str().unwrap().to_owned(),
        source_id: value["sourceId"].as_str().unwrap().to_owned(),
        score: tagged_f64(&value["score"]),
        expected_uncertainty_reduction: tagged_f64(&value["expectedUncertaintyReduction"]),
        reasons: string_array(&value["reasons"]),
    }
}

fn assert_same_f64(actual: f64, expected: f64, label: &str) {
    if actual.is_nan() && expected.is_nan() {
        return;
    }
    assert_eq!(
        actual.to_bits(),
        expected.to_bits(),
        "{label}: actual {actual:?}, expected {expected:?}"
    );
}

fn optional_string(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn js_arg_value(value: &Value) -> JsArgValue {
    if let Some(object) = value.as_object() {
        if object.len() == 1 {
            if let Some(tag) = object.get("$arg").and_then(Value::as_str) {
                return match tag {
                    "undefined" => JsArgValue::Undefined,
                    "circular" => JsArgValue::Circular,
                    other => panic!("unknown argument tag {other}"),
                };
            }
            if let Some(tag) = object.get("$number").and_then(Value::as_str) {
                return JsArgValue::Number(match tag {
                    "NaN" => f64::NAN,
                    "Infinity" => f64::INFINITY,
                    "-Infinity" => f64::NEG_INFINITY,
                    "-0" => -0.0,
                    other => panic!("unknown number tag {other}"),
                });
            }
        }
        if object.get("$arg").and_then(Value::as_str) == Some("bigint") {
            return JsArgValue::BigInt(object["value"].as_str().unwrap().to_owned());
        }
        return JsArgValue::Object(
            object
                .iter()
                .map(|(key, item)| (key.clone(), js_arg_value(item)))
                .collect(),
        );
    }
    match value {
        Value::Null => JsArgValue::Null,
        Value::Bool(flag) => JsArgValue::Bool(*flag),
        Value::Number(number) => JsArgValue::Number(number.as_f64().unwrap()),
        Value::String(text) => JsArgValue::String(text.clone()),
        Value::Array(items) => JsArgValue::Array(items.iter().map(js_arg_value).collect()),
        Value::Object(_) => unreachable!(),
    }
}

fn repeat_config_overrides(row: &Value) -> RepeatGuardConfigOverrides {
    let Some(config) = row.get("configOverrides") else {
        return RepeatGuardConfigOverrides::default();
    };
    RepeatGuardConfigOverrides {
        tool_repeat_window_ms: config.get("toolRepeatWindowMs").map(tagged_f64),
        tool_repeat_threshold: config.get("toolRepeatThreshold").map(tagged_f64),
        hypothesis_repeat_ratio: config.get("hypothesisRepeatRatio").map(tagged_f64),
        max_failure_attempts: config.get("maxFailureAttempts").map(tagged_f64),
        max_tracked_invocations: config.get("maxTrackedInvocations").map(tagged_f64),
        whitelisted_tools: config.get("whitelistedTools").map(|tools| {
            tools
                .as_array()
                .unwrap()
                .iter()
                .map(|tool| tool.as_str().unwrap().to_owned())
                .collect()
        }),
    }
}

fn repeat_config(row: &Value) -> modus_agent_runtime::repeat_guards::RepeatGuardConfig {
    repeat_guard_config(&repeat_config_overrides(row))
}

fn tool_invocation(value: &Value) -> ToolInvocation {
    ToolInvocation {
        session_id: optional_string(value, "sessionId"),
        run_id: optional_string(value, "runId"),
        tool_name: value["toolName"].as_str().unwrap().to_owned(),
        args_fingerprint: value["argsFingerprint"].as_str().unwrap().to_owned(),
        timestamp: tagged_f64(&value["timestamp"]),
        tool_call_id: optional_string(value, "toolCallId"),
        outcome: optional_string(value, "outcome"),
        result_fingerprint: optional_string(value, "resultFingerprint"),
        progress_fingerprint: optional_string(value, "progressFingerprint"),
    }
}

fn repeat_pattern(value: &Value) -> RepeatPattern {
    RepeatPattern {
        tool_name: value["toolName"].as_str().unwrap().to_owned(),
        count: tagged_f64(&value["count"]),
        window_ms: tagged_f64(&value["windowMs"]),
        identical: value["identical"].as_bool().unwrap(),
        args_fingerprint: optional_string(value, "argsFingerprint"),
        reasons: string_array(&value["reasons"]),
        pattern_kind: optional_string(value, "patternKind"),
    }
}

fn assert_repeat_pattern_eq(actual: &RepeatPattern, expected: &RepeatPattern, label: &str) {
    assert_eq!(actual.tool_name, expected.tool_name, "{label} toolName");
    assert_same_f64(actual.count, expected.count, &format!("{label} count"));
    assert_same_f64(
        actual.window_ms,
        expected.window_ms,
        &format!("{label} windowMs"),
    );
    assert_eq!(actual.identical, expected.identical, "{label} identical");
    assert_eq!(
        actual.args_fingerprint, expected.args_fingerprint,
        "{label} argsFingerprint"
    );
    assert_eq!(actual.reasons, expected.reasons, "{label} reasons");
    assert_eq!(
        actual.pattern_kind, expected.pattern_kind,
        "{label} patternKind"
    );
}

fn failure_attempt(value: &Value) -> FailureAttempt {
    FailureAttempt {
        strategy_code: value["strategyCode"].as_str().unwrap().to_owned(),
        hypothesis_code: optional_string(value, "hypothesisCode"),
        revision: optional_string(value, "revision"),
        status: value["status"].as_str().unwrap().to_owned(),
    }
}

fn dominant_signature(value: &Value) -> DominantSignature {
    DominantSignature {
        signature: value["signature"].as_str().unwrap().to_owned(),
        count: tagged_f64(&value["count"]),
        strategy_code: value["strategyCode"].as_str().unwrap().to_owned(),
    }
}

fn hypothesis_analysis(value: &Value) -> HypothesisRepeatAnalysis {
    HypothesisRepeatAnalysis {
        is_repeating: value["isRepeating"].as_bool().unwrap(),
        total_attempts: tagged_f64(&value["totalAttempts"]),
        unique_signatures: tagged_f64(&value["uniqueSignatures"]),
        ratio: tagged_f64(&value["ratio"]),
        dominant_signatures: value["dominantSignatures"]
            .as_array()
            .unwrap()
            .iter()
            .map(dominant_signature)
            .collect(),
        reasons: string_array(&value["reasons"]),
    }
}

fn assert_hypothesis_eq(
    actual: &HypothesisRepeatAnalysis,
    expected: &HypothesisRepeatAnalysis,
    label: &str,
) {
    assert_eq!(
        actual.is_repeating, expected.is_repeating,
        "{label} isRepeating"
    );
    assert_same_f64(
        actual.total_attempts,
        expected.total_attempts,
        &format!("{label} totalAttempts"),
    );
    assert_same_f64(
        actual.unique_signatures,
        expected.unique_signatures,
        &format!("{label} uniqueSignatures"),
    );
    assert_same_f64(actual.ratio, expected.ratio, &format!("{label} ratio"));
    assert_eq!(
        actual.dominant_signatures.len(),
        expected.dominant_signatures.len(),
        "{label} dominant length"
    );
    for (index, (actual, expected)) in actual
        .dominant_signatures
        .iter()
        .zip(&expected.dominant_signatures)
        .enumerate()
    {
        assert_eq!(
            actual.signature, expected.signature,
            "{label} dominant {index}"
        );
        assert_same_f64(
            actual.count,
            expected.count,
            &format!("{label} dominant {index} count"),
        );
        assert_eq!(
            actual.strategy_code, expected.strategy_code,
            "{label} dominant {index} strategyCode"
        );
    }
    assert_eq!(actual.reasons, expected.reasons, "{label} reasons");
}

fn failure_loop_action_value(action: &FailureLoopAction) -> Value {
    let mut object = Map::new();
    match action {
        FailureLoopAction::ChangeStrategy {
            suggestion,
            reason_codes,
        } => {
            object.insert(
                "action".to_owned(),
                Value::String("change_strategy".to_owned()),
            );
            object.insert("suggestion".to_owned(), Value::String(suggestion.clone()));
            object.insert(
                "reasonCodes".to_owned(),
                Value::Array(reason_codes.iter().cloned().map(Value::String).collect()),
            );
        }
        FailureLoopAction::Delegate {
            role,
            task,
            reason_codes,
        } => {
            object.insert("action".to_owned(), Value::String("delegate".to_owned()));
            object.insert("role".to_owned(), Value::String(role.clone()));
            object.insert("task".to_owned(), Value::String(task.clone()));
            object.insert(
                "reasonCodes".to_owned(),
                Value::Array(reason_codes.iter().cloned().map(Value::String).collect()),
            );
        }
        FailureLoopAction::ConsultOracle {
            reason,
            reason_codes,
        } => {
            object.insert(
                "action".to_owned(),
                Value::String("consult_oracle".to_owned()),
            );
            object.insert("reason".to_owned(), Value::String(reason.clone()));
            object.insert(
                "reasonCodes".to_owned(),
                Value::Array(reason_codes.iter().cloned().map(Value::String).collect()),
            );
        }
        FailureLoopAction::CircuitBreak {
            reason,
            reason_codes,
        } => {
            object.insert(
                "action".to_owned(),
                Value::String("circuit_break".to_owned()),
            );
            object.insert("reason".to_owned(), Value::String(reason.clone()));
            object.insert(
                "reasonCodes".to_owned(),
                Value::Array(reason_codes.iter().cloned().map(Value::String).collect()),
            );
        }
    }
    Value::Object(object)
}

fn assert_same_scores(
    actual: &[ContextUncertaintyScore],
    expected: &[ContextUncertaintyScore],
    label: &str,
) {
    assert_eq!(actual.len(), expected.len(), "{label} length");
    for (index, (actual, expected)) in actual.iter().zip(expected).enumerate() {
        let item = format!("{label}[{index}]");
        assert_eq!(actual.id, expected.id, "{item} id");
        assert_eq!(actual.source_id, expected.source_id, "{item} sourceId");
        assert_same_f64(actual.score, expected.score, &format!("{item} score"));
        assert_same_f64(
            actual.expected_uncertainty_reduction,
            expected.expected_uncertainty_reduction,
            &format!("{item} expectedUncertaintyReduction"),
        );
        assert_eq!(actual.reasons, expected.reasons, "{item} reasons");
    }
}

#[test]
fn context_engine_matches_typescript() {
    let fixture = fixture("context-engine.json");
    let collator = formatjs_intl_collator::Collator::new(
        &["en-US".to_owned()],
        &formatjs_intl_collator::Options::default(),
    )
    .unwrap();
    let compare_ids = |left: &str, right: &str| {
        let left_units: Vec<u16> = left.encode_utf16().collect();
        let right_units: Vec<u16> = right.encode_utf16().collect();
        match collator.compare(&left_units, &right_units) {
            -1 => std::cmp::Ordering::Less,
            1 => std::cmp::Ordering::Greater,
            _ => std::cmp::Ordering::Equal,
        }
    };

    for row in fixture["scoreCases"].as_array().unwrap() {
        let name = row["name"].as_str().unwrap();
        let input_value = &row["input"];
        let input = ScoreContextCandidatesInput {
            candidates: input_value["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .map(context_candidate)
                .collect(),
            unresolved_criterion_ids: string_array(&input_value["unresolvedCriterionIds"]),
            open_question_ids: string_array(&input_value["openQuestionIds"]),
            token_budget: tagged_optional_f64(input_value.get("tokenBudget")),
            limit: tagged_optional_f64(input_value.get("limit")),
        };
        let actual = score_context_candidates(&input, &compare_ids);
        let expected: Vec<_> = row["expected"]
            .as_array()
            .unwrap()
            .iter()
            .map(context_score)
            .collect();
        assert_same_scores(&actual, &expected, name);
    }

    for row in fixture["selectionCases"].as_array().unwrap() {
        let name = row["name"].as_str().unwrap();
        let scores: Vec<_> = row["scores"]
            .as_array()
            .unwrap()
            .iter()
            .map(context_score)
            .collect();
        let candidate_tokens: HashMap<String, f64> = row["candidateTokens"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| (entry[0].as_str().unwrap().to_owned(), tagged_f64(&entry[1])))
            .collect();
        let actual = select_uncertainty_reducing_ids(
            &scores,
            tagged_f64(&row["tokenBudget"]),
            &candidate_tokens,
        );
        let expected = string_array(&row["expected"]);
        assert_eq!(actual, expected, "{name}");
    }
}

#[test]
fn qa_output_metadata_matches_typescript() {
    let fixture = fixture("qa-output-metadata.json");

    for row in fixture["extractionCases"].as_array().unwrap() {
        let input = &row["input"];
        let actual = extract_shell_tool_output_for_qa(
            input["toolName"].as_str().unwrap(),
            input.get("content"),
            input.get("details"),
        );
        assert_eq!(
            actual.capture.as_str(),
            row["expected"]["capture"].as_str().unwrap(),
            "{} capture",
            row["name"]
        );
        assert_eq!(
            actual.output.as_deref(),
            row["expected"].get("output").and_then(Value::as_str),
            "{} output",
            row["name"]
        );
    }

    for (section, cargo) in [("jsCases", false), ("cargoCases", true)] {
        for row in fixture[section].as_array().unwrap() {
            let capture = QACheckOutputCapture::parse(row["capture"].as_str().unwrap()).unwrap();
            let output = row.get("output").and_then(Value::as_str);
            let actual = if cargo {
                create_cargo_test_output_metadata(capture, output)
            } else {
                create_js_test_output_metadata(capture, output)
            };
            assert_eq!(
                qa_check_output_metadata_value(&actual),
                row["expected"],
                "{}",
                row["name"]
            );
        }
    }

    for (section, cargo) in [("captureJsCases", false), ("captureCargoCases", true)] {
        for row in fixture[section].as_array().unwrap() {
            let input = &row["input"];
            let actual = if cargo {
                capture_cargo_test_output_metadata(
                    input["toolName"].as_str().unwrap(),
                    input.get("content"),
                    input.get("details"),
                )
            } else {
                capture_js_test_output_metadata(
                    input["toolName"].as_str().unwrap(),
                    input.get("content"),
                    input.get("details"),
                )
            };
            assert_eq!(
                qa_check_output_metadata_value(&actual),
                row["expected"],
                "{}",
                row["name"]
            );
        }
    }
}

#[test]
fn qa_readonly_inspection_matches_typescript() {
    let fixture = fixture("qa-readonly-inspection.json");
    for row in fixture["cases"].as_array().unwrap() {
        let input = &row["input"];
        assert_eq!(
            recognize_readonly_inspection_command(
                input["toolName"].as_str().unwrap(),
                input.get("command").and_then(Value::as_str),
            ),
            row["expected"].as_bool().unwrap(),
            "{}",
            row["name"]
        );
    }
}

#[test]
fn rule_scoping_matches_typescript() {
    let fixture = fixture("rule-scoping.json");
    for row in fixture["globCases"].as_array().unwrap() {
        assert_eq!(
            rule_glob_matches(
                row["patterns"].as_str().unwrap(),
                row["path"].as_str().unwrap(),
            ),
            row["expected"].as_bool().unwrap(),
            "{}",
            row["name"]
        );
    }
    for row in fixture["intelligentCases"].as_array().unwrap() {
        assert_eq!(
            intelligent_rule_applies(
                row["description"].as_str().unwrap(),
                row["query"].as_str().unwrap(),
            ),
            row["expected"].as_bool().unwrap(),
            "{}",
            row["name"]
        );
    }
    for row in fixture["frontmatterCases"].as_array().unwrap() {
        let actual = parse_mdc_frontmatter(row["text"].as_str().unwrap());
        let actual_keys: Vec<&str> = actual.data.keys().map(String::as_str).collect();
        assert_eq!(
            Value::Object(actual.data.clone()),
            row["expected"]["data"],
            "{} data",
            row["name"]
        );
        assert_eq!(
            actual.body,
            row["expected"]["body"].as_str().unwrap(),
            "{} body",
            row["name"]
        );
        let expected_keys: Vec<&str> = row["expectedKeyOrder"]
            .as_array()
            .unwrap()
            .iter()
            .map(|key| key.as_str().unwrap())
            .collect();
        assert_eq!(actual_keys, expected_keys, "{} key order", row["name"]);
    }
}

fn spill_policy_patch(value: &Value) -> Option<ToolResultPolicyPatch> {
    if value.is_null() {
        return None;
    }
    Some(ToolResultPolicyPatch {
        spill_threshold_bytes: value["spillThresholdBytes"].as_f64(),
        max_inline_lines: value["maxInlineLines"].as_f64(),
        preview_head_lines: value["previewHeadLines"].as_f64(),
        preview_tail_lines: value["previewTailLines"].as_f64(),
        preview_head_chars: value["previewHeadChars"].as_f64(),
        preview_tail_chars: value["previewTailChars"].as_f64(),
    })
}

#[test]
fn tool_result_spill_matches_typescript() {
    let fixture = fixture("tool-result-spill.json");
    for row in fixture["evaluationCases"].as_array().unwrap() {
        let actual = evaluate_tool_spill(
            row["toolName"].as_str().unwrap(),
            row["output"].as_str().unwrap(),
            spill_policy_patch(&row["customPolicy"]),
        );
        assert_eq!(
            actual.should_spill,
            row["expected"]["shouldSpill"].as_bool().unwrap(),
            "{} shouldSpill",
            row["name"]
        );
        assert_eq!(
            actual.reason.map(|reason| reason.as_str()),
            if row["expected"]["reason"].is_string() {
                Some(row["expected"]["reason"].as_str().unwrap())
            } else {
                None
            },
            "{} reason",
            row["name"]
        );
        assert_eq!(
            actual.size_bytes,
            row["expected"]["sizeBytes"].as_u64().unwrap() as usize,
            "{} sizeBytes",
            row["name"]
        );
        assert_eq!(
            actual.line_count,
            row["expected"]["lineCount"].as_u64().unwrap() as usize,
            "{} lineCount",
            row["name"]
        );
        assert_eq!(
            actual.policy.to_json(),
            row["expected"]["policy"],
            "{} policy",
            row["name"]
        );
    }
    for row in fixture["previewCases"].as_array().unwrap() {
        let policy_value = spill_policy_patch(&row["policy"]).unwrap();
        let policy = modus_agent_runtime::tool_result_spill::effective_tool_result_policy(
            "",
            Some(policy_value),
        );
        let input = SpillPreviewInput {
            id: row["id"].as_str().unwrap(),
            size_bytes: row["sizeBytes"].as_u64().unwrap(),
            full_content: row["fullContent"].as_str().unwrap(),
        };
        assert_eq!(
            generate_spill_preview(&input, &policy),
            row["expected"].as_str().unwrap(),
            "{}",
            row["name"]
        );
    }
}

#[test]
fn repeat_guards_match_typescript() {
    let fixture = fixture("repeat-guards.json");

    for row in fixture["fingerprintCases"].as_array().unwrap() {
        assert_eq!(
            fingerprint_tool_args(&js_arg_value(&row["args"])),
            row["expected"].as_str().unwrap(),
            "{}",
            row["name"]
        );
    }

    for row in fixture["repeatToolsCases"].as_array().unwrap() {
        let invocations = row["invocations"]
            .as_array()
            .unwrap()
            .iter()
            .map(tool_invocation)
            .collect::<Vec<_>>();
        let actual =
            detect_repeat_tools(&invocations, &repeat_config(row), tagged_f64(&row["now"]));
        let expected = row["expected"]
            .as_array()
            .unwrap()
            .iter()
            .map(repeat_pattern)
            .collect::<Vec<_>>();
        assert_eq!(actual.len(), expected.len(), "{} length", row["name"]);
        for (index, (actual, expected)) in actual.iter().zip(&expected).enumerate() {
            assert_repeat_pattern_eq(
                actual,
                expected,
                &format!("{} pattern {index}", row["name"].as_str().unwrap()),
            );
        }
    }

    for row in fixture["unproductiveCases"].as_array().unwrap() {
        let invocations = row["invocations"]
            .as_array()
            .unwrap()
            .iter()
            .map(tool_invocation)
            .collect::<Vec<_>>();
        let actual = detect_unproductive_tool_repeat(
            &invocations,
            row["toolName"].as_str().unwrap(),
            &js_arg_value(&row["args"]),
            &repeat_config(row),
            tagged_f64(&row["now"]),
        );
        if row["expected"].is_null() {
            assert!(actual.is_none(), "{}", row["name"]);
        } else {
            assert_repeat_pattern_eq(
                &actual.unwrap(),
                &repeat_pattern(&row["expected"]),
                row["name"].as_str().unwrap(),
            );
        }
    }

    for row in fixture["hypothesisCases"].as_array().unwrap() {
        let attempts = row["attempts"]
            .as_array()
            .unwrap()
            .iter()
            .map(failure_attempt)
            .collect::<Vec<_>>();
        let actual = detect_repeat_hypothesis(&attempts, &repeat_config(row));
        assert_hypothesis_eq(
            &actual,
            &hypothesis_analysis(&row["expected"]),
            row["name"].as_str().unwrap(),
        );
    }

    for row in fixture["failureLoopCases"].as_array().unwrap() {
        let attempts = row["attempts"]
            .as_array()
            .unwrap()
            .iter()
            .map(failure_attempt)
            .collect::<Vec<_>>();
        let repeat_tools = row["repeatTools"]
            .as_array()
            .unwrap()
            .iter()
            .map(repeat_pattern)
            .collect::<Vec<_>>();
        let hypothesis = row.get("hypothesisAnalysis").map(hypothesis_analysis);
        let actual = detect_failure_loop(&attempts, &repeat_tools, hypothesis, &repeat_config(row));
        if row["expected"].is_null() {
            assert!(actual.is_none(), "{}", row["name"]);
        } else {
            assert_eq!(
                failure_loop_action_value(&actual.unwrap()),
                row["expected"],
                "{}",
                row["name"]
            );
        }
    }
}

#[test]
fn compaction_pruner_matches_typescript() {
    let fixture = fixture("compaction-pruner.json");

    for row in fixture["duplicateCases"].as_array().unwrap() {
        let allowed_tool_names = row.get("allowedToolNames").map(|names| {
            names
                .as_array()
                .unwrap()
                .iter()
                .map(|name| name.as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        });
        let actual = prune_duplicate_tool_results(
            row["messages"].as_array().unwrap(),
            allowed_tool_names.as_deref(),
        );
        assert_eq!(
            serde_json::to_string(&actual.messages).unwrap(),
            serde_json::to_string(&row["expected"]["messages"]).unwrap(),
            "{} messages",
            row["name"]
        );
        assert_eq!(
            actual.pruned_count as u64,
            row["expected"]["prunedCount"].as_u64().unwrap(),
            "{} prunedCount",
            row["name"]
        );
        assert_eq!(
            actual.measured_context_bytes_removed as u64,
            row["expected"]["measuredContextBytesRemoved"]
                .as_u64()
                .unwrap(),
            "{} measuredContextBytesRemoved",
            row["name"]
        );
        assert_eq!(
            actual.estimated_tokens_saved as u64,
            row["expected"]["estimatedTokensSaved"].as_u64().unwrap(),
            "{} estimatedTokensSaved",
            row["name"]
        );
    }

    for row in fixture["estimateCases"].as_array().unwrap() {
        assert_eq!(
            estimate_tokens(row["text"].as_str().unwrap()) as u64,
            row["expected"].as_u64().unwrap(),
            "{:?}",
            row["text"]
        );
    }

    for row in fixture["identifyCases"].as_array().unwrap() {
        let empty_paths = Vec::new();
        let never_prune_paths = row
            .get("neverPrunePaths")
            .and_then(Value::as_array)
            .unwrap_or(&empty_paths)
            .iter()
            .map(|path| path.as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        let actual = identify_prune_candidates(
            row["messages"].as_array().unwrap(),
            row.get("minCandidateBytes").and_then(Value::as_f64),
            &never_prune_paths,
            row["nowMs"].as_f64().unwrap(),
        );
        let actual_json = Value::Array(actual.iter().map(prune_candidate_value).collect());
        assert_eq!(
            serde_json::to_string(&actual_json).unwrap(),
            serde_json::to_string(&row["expected"]).unwrap(),
            "{}",
            row["name"]
        );
    }

    for row in fixture["pruneCases"].as_array().unwrap() {
        let candidates = row["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .map(PruneCandidate::from_json)
            .collect::<Vec<_>>();
        let actual = prune_candidates(&candidates, row["targetTokensToSave"].as_f64().unwrap());
        assert_eq!(
            actual.pruned_ids,
            row["expected"]["prunedIds"]
                .as_array()
                .unwrap()
                .iter()
                .map(|id| id.as_str().unwrap().to_owned())
                .collect::<Vec<_>>(),
            "{} prunedIds",
            row["name"]
        );
        assert_eq!(
            actual.saved_bytes as u64,
            row["expected"]["savedBytes"].as_u64().unwrap(),
            "{} savedBytes",
            row["name"]
        );
        assert_eq!(
            actual.saved_tokens as u64,
            row["expected"]["savedTokens"].as_u64().unwrap(),
            "{} savedTokens",
            row["name"]
        );
        assert_eq!(
            actual.replacements,
            row["expected"]["replacementEntries"]
                .as_array()
                .unwrap()
                .iter()
                .map(|entry| {
                    (
                        entry[0].as_str().unwrap().to_owned(),
                        entry[1].as_str().unwrap().to_owned(),
                    )
                })
                .collect::<Vec<_>>(),
            "{} replacementEntries",
            row["name"]
        );
    }
}
