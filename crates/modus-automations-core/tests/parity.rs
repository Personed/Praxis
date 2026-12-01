use modus_automations_core::{AutomationActiveLedger, LedgerDecision};
use serde_json::Value;

fn fixture() -> Value {
    serde_json::from_str(include_str!("fixtures/automation-active-ledger.json")).unwrap()
}

fn decisions_json(decisions: Vec<LedgerDecision>) -> Value {
    Value::Array(
        decisions
            .into_iter()
            .map(|decision| serde_json::to_value(decision).unwrap())
            .collect(),
    )
}

fn apply(ledger: &mut AutomationActiveLedger, op: &Value) -> Value {
    let kind = op["type"].as_str().unwrap();
    let decisions = match kind {
        "reserve" => ledger.reserve(
            op["executionId"].as_str().unwrap(),
            op["automationId"].as_str().unwrap(),
            op["windowOpen"].as_bool().unwrap(),
        ),
        "beginStartup" => {
            ledger.begin_startup();
            Vec::new()
        }
        "cancelRequested" => ledger.cancel_requested(op["reason"].as_str().unwrap()),
        "windowClosed" => ledger.window_closed(op["reason"].as_str().unwrap()),
        "serviceStopped" => ledger.service_stopped(op["reason"].as_str().unwrap()),
        "sessionAttached" => ledger.session_attached(op["sessionId"].as_str().unwrap()),
        "questionPending" => ledger.question_pending(op["sessionId"].as_str().unwrap()),
        "turnSettled" => ledger.turn_settled(op["outcome"].as_str().unwrap(), op["error"].as_str()),
        "failBeforePrompt" => {
            ledger.fail_before_prompt(op["code"].as_str(), op["message"].as_str().unwrap())
        }
        "cancelAfterAttachBeforePrompt" => ledger.cancel_after_attach_before_prompt(),
        "cleanupSucceeded" => ledger.cleanup_succeeded(),
        "cleanupFailed" => ledger.cleanup_failed(op["message"].as_str().unwrap()),
        "terminalPersisted" => ledger.terminal_persisted(),
        "terminalPersistFailed" => ledger.terminal_persist_failed(op["message"].as_str().unwrap()),
        other => panic!("unknown ledger op {other}"),
    };
    decisions_json(decisions)
}

#[test]
fn active_ledger_matches_service_scenario_fixtures() {
    for scenario in fixture()["scenarios"].as_array().unwrap() {
        let name = scenario["name"].as_str().unwrap();
        let mut ledger = AutomationActiveLedger::default();
        let mut actual_decisions = Vec::new();
        for op in scenario["ops"].as_array().unwrap() {
            let decisions = apply(&mut ledger, op);
            actual_decisions.push(decisions);
        }
        assert_eq!(
            Value::Array(actual_decisions),
            scenario["expected"]["decisions"],
            "{name}: decisions"
        );
        for (key, expected) in scenario["expected"]["state"].as_object().unwrap() {
            assert_eq!(&ledger.snapshot()[key], expected, "{name}: state {key}");
        }
    }
}

#[test]
fn runtime_orchestrator_matches_shared_translation_fixtures() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/runtime-orchestrator.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        assert_eq!(
            modus_automations_core::runtime_orchestrator::translate_runtime_input(
                &case["lease"],
                &case["input"]
            )
            .unwrap(),
            case["expected"],
            "{name}: translation"
        );
    }
    for case in fixture["invalidCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        assert_eq!(
            modus_automations_core::runtime_orchestrator::translate_runtime_input(
                &case["lease"],
                &case["input"]
            )
            .unwrap_err(),
            case["error"].as_str().unwrap(),
            "{name}: error"
        );
    }
}

#[test]
fn publication_bridge_matches_shared_renderer_fixtures() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/automation-publication-bridge.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        assert_eq!(
            modus_automations_core::publication_bridge::translate_publication_batch(
                &case["context"],
                &case["input"]
            )
            .unwrap(),
            case["expected"],
            "{name}: publication plan"
        );
    }
    for case in fixture["invalidCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        assert_eq!(
            modus_automations_core::publication_bridge::translate_publication_batch(
                &case["context"],
                &case["input"]
            )
            .unwrap_err(),
            case["error"].as_str().unwrap(),
            "{name}: error"
        );
    }
}

#[test]
fn scheduler_tick_matches_shared_ordering_fixtures() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/automation-scheduler-tick.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        assert_eq!(
            modus_automations_core::scheduler_tick::translate_scheduler_tick(
                &case["context"],
                &case["input"]
            )
            .unwrap(),
            case["expected"],
            "{name}: scheduler plan"
        );
    }
    for case in fixture["invalidCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        assert_eq!(
            modus_automations_core::scheduler_tick::translate_scheduler_tick(
                &case["context"],
                &case["input"]
            )
            .unwrap_err(),
            case["error"].as_str().unwrap(),
            "{name}: error"
        );
    }
}

#[test]
fn ownership_handoff_matches_shared_lifecycle_fixtures() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/automation-ownership-handoff.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        assert_eq!(
            modus_automations_core::ownership_handoff::translate_ownership_handoff(
                &case["context"],
                &case["input"]
            )
            .unwrap(),
            case["expected"],
            "{name}: ownership plan"
        );
    }
    for case in fixture["invalidCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        assert_eq!(
            modus_automations_core::ownership_handoff::translate_ownership_handoff(
                &case["context"],
                &case["input"]
            )
            .unwrap_err(),
            case["error"].as_str().unwrap(),
            "{name}: error"
        );
    }
}
