use modus_terminal_core::contracts::TerminalInfo;
use modus_terminal_core::host_protocol::HostEvent;
use modus_terminal_core::registry::{Effects, TerminalRegistry};
use serde::Deserialize;
use serde_json::json;

#[derive(Debug, Deserialize)]
struct Fixture {
    scenarios: Vec<Scenario>,
    #[serde(rename = "hostExit")]
    host_exit: HostExitScenario,
}

#[derive(Debug, Deserialize)]
struct Scenario {
    name: String,
    infos: Vec<TerminalInfo>,
    steps: Vec<Step>,
    #[serde(rename = "expectedIds")]
    expected_ids: Vec<String>,
    #[serde(rename = "expectedRecords")]
    expected_records: Vec<ExpectedRecord>,
}

#[derive(Debug, Deserialize)]
struct HostExitScenario {
    infos: Vec<TerminalInfo>,
    steps: Vec<Step>,
    #[serde(rename = "endedAt")]
    ended_at: String,
    #[serde(rename = "expectedEffects")]
    expected_effects: ExpectedEffects,
    #[serde(rename = "expectedIds")]
    expected_ids: Vec<String>,
    #[serde(rename = "expectedRecords")]
    expected_records: Vec<ExpectedRecord>,
}

#[derive(Debug, Deserialize)]
struct Step {
    event: HostEvent,
    #[serde(rename = "endedAt")]
    ended_at: String,
    #[serde(rename = "expectedEffects")]
    expected_effects: ExpectedEffects,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct ExpectedEffects {
    events: Vec<serde_json::Value>,
    data_changed: Vec<String>,
    exited: Vec<String>,
    pruned: Vec<String>,
    managed_process_changed: bool,
}

#[derive(Debug, Deserialize)]
struct ExpectedRecord {
    id: String,
    info: TerminalInfo,
    output: ExpectedOutput,
    exited: bool,
}

#[derive(Debug, Deserialize)]
struct ExpectedOutput {
    text: String,
    produced: u64,
}

fn effects_json(effects: Effects) -> serde_json::Value {
    json!({
        "events": effects.events,
        "dataChanged": effects.data_changed,
        "exited": effects.exited,
        "pruned": effects.pruned,
        "managedProcessChanged": effects.managed_process_changed,
    })
}

fn expected_effects_json(expected: &ExpectedEffects) -> serde_json::Value {
    json!({
        "events": expected.events,
        "dataChanged": expected.data_changed,
        "exited": expected.exited,
        "pruned": expected.pruned,
        "managedProcessChanged": expected.managed_process_changed,
    })
}

fn registry_for(infos: &[TerminalInfo]) -> TerminalRegistry {
    let mut registry = TerminalRegistry::default();
    for info in infos {
        registry.insert(info.clone());
    }
    registry
}

fn assert_records(
    registry: &TerminalRegistry,
    expected_ids: &[String],
    expected_records: &[ExpectedRecord],
    context: &str,
) {
    let ids: Vec<String> = registry.list().into_iter().map(|info| info.id).collect();
    assert_eq!(ids, expected_ids, "{context}: ids");
    for expected in expected_records {
        let actual = registry
            .get(&expected.id)
            .unwrap_or_else(|| panic!("{context}: missing {}", expected.id));
        assert_eq!(
            actual.info, expected.info,
            "{context}: info {}",
            expected.id
        );
        assert_eq!(
            actual.output, expected.output.text,
            "{context}: output {}",
            expected.id
        );
        assert_eq!(
            actual.produced, expected.output.produced,
            "{context}: produced {}",
            expected.id
        );
        assert_eq!(
            actual.exited, expected.exited,
            "{context}: exited {}",
            expected.id
        );
    }
}

#[test]
fn host_event_reducer_matches_shared_fixtures() {
    let fixture: Fixture = serde_json::from_str(include_str!("fixtures/host-events.json")).unwrap();
    for scenario in &fixture.scenarios {
        let mut registry = registry_for(&scenario.infos);
        for step in &scenario.steps {
            let actual = registry.apply_host_event(step.event.clone(), &step.ended_at);
            assert_eq!(
                effects_json(actual),
                expected_effects_json(&step.expected_effects),
                "{}: effects for {:?}",
                scenario.name,
                step.event
            );
        }
        assert_records(
            &registry,
            &scenario.expected_ids,
            &scenario.expected_records,
            &scenario.name,
        );
    }
}

#[test]
fn host_exit_matches_shared_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!("fixtures/host-events.json")).unwrap();
    let scenario = &fixture.host_exit;
    let mut registry = registry_for(&scenario.infos);
    for step in &scenario.steps {
        registry.apply_host_event(step.event.clone(), &step.ended_at);
    }
    let actual = registry.host_exited(&scenario.ended_at);
    assert_eq!(
        effects_json(actual),
        expected_effects_json(&scenario.expected_effects)
    );
    assert_records(
        &registry,
        &scenario.expected_ids,
        &scenario.expected_records,
        "host exit",
    );
}
