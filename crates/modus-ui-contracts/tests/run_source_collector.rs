use modus_ui_contracts::{RunSourceError, collect_run_sources};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    input: Input,
    expected: serde_json::Value,
}
#[derive(Deserialize)]
struct Input {
    #[serde(rename = "targetRunId")]
    target_run_id: String,
    events: Vec<serde_json::Value>,
}

#[test]
fn run_source_collector_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/run-source-collector.cases.json"
    ))
    .expect("fixture");
    assert_eq!(fixture.cases.len(), 5);
    for case in fixture.cases {
        let items: Vec<serde_json::Value> = case
            .input
            .events
            .iter()
            .enumerate()
            .map(|(index, event)| {
                serde_json::json!({
                    "id": format!("event-{index}"),
                    "event": event,
                })
            })
            .collect();
        let actual = match collect_run_sources(&items, &case.input.target_run_id) {
            Ok(sources) => serde_json::Value::Array(sources),
            Err(RunSourceError::Attribution) => {
                serde_json::Value::String("attribution".to_string())
            }
            Err(RunSourceError::Limit) => serde_json::Value::String("limit".to_string()),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
