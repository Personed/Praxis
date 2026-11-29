use modus_ui_contracts::{
    append_agent_events, append_unique_agent_events, prepend_agent_event_page,
};
use serde::Deserialize;
#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}
fn list(v: &serde_json::Value, k: &str) -> Vec<serde_json::Value> {
    v.get(k)
        .and_then(|x| x.as_array())
        .cloned()
        .unwrap_or_default()
}
#[test]
fn agent_events_match_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/agent-events.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "append" => append_agent_events(
                &list(&case.input, "events"),
                &list(&case.input, "nextItems"),
            ),
            "appendUnique" => append_unique_agent_events(
                &list(&case.input, "events"),
                &list(&case.input, "nextItems"),
            ),
            "prepend" => {
                prepend_agent_event_page(&list(&case.input, "current"), &list(&case.input, "older"))
            }
            other => panic!("unknown operation {other}"),
        };
        assert_eq!(
            serde_json::Value::Array(actual),
            case.expected,
            "{}",
            case.name
        );
    }
}
