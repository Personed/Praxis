use modus_ui_contracts::{is_chat_running, latest_session_status};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct RunStateFixture {
    version: u32,
    cases: Vec<RunStateCase>,
}

#[derive(Debug, Deserialize)]
struct RunStateCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[test]
fn run_state_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/run-state.cases.json");
    let fixture: RunStateFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        match case.operation.as_str() {
            "latest" => {
                let events = case
                    .input
                    .get("events")
                    .and_then(serde_json::Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                assert_eq!(
                    latest_session_status(&events),
                    case.expected,
                    "{}",
                    case.name
                );
            }
            "running" => {
                let actual = is_chat_running(
                    case.input.get("status").unwrap_or(&serde_json::Value::Null),
                    case.input
                        .get("aborting")
                        .and_then(serde_json::Value::as_bool)
                        .unwrap_or(false),
                    case.input
                        .get("pendingPrompt")
                        .and_then(serde_json::Value::as_bool)
                        .unwrap_or(false),
                );
                assert_eq!(
                    serde_json::Value::Bool(actual),
                    case.expected,
                    "{}",
                    case.name
                );
            }
            operation => panic!("unknown operation {operation}"),
        }
    }
}
