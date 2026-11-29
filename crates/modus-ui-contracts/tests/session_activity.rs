use modus_ui_contracts::{
    affects_session_activity, merge_session_activity_snapshots, reduce_session_activity,
    session_activity_from_snapshot,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct SessionActivityFixture {
    version: u32,
    cases: Vec<SessionActivityCase>,
}

#[derive(Debug, Deserialize)]
struct SessionActivityCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

fn nullable<'a>(value: Option<&'a serde_json::Value>) -> Option<&'a serde_json::Value> {
    value.filter(|entry| !entry.is_null())
}

#[test]
fn session_activity_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/session-activity.cases.json");
    let fixture: SessionActivityFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "reduce" => reduce_session_activity(
                nullable(case.input.get("current")),
                case.input.get("event").unwrap_or(&serde_json::Value::Null),
                case.input
                    .get("watched")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false),
            ),
            "snapshot" => session_activity_from_snapshot(
                nullable(case.input.get("current")),
                case.input
                    .get("snapshot")
                    .unwrap_or(&serde_json::Value::Null),
                case.input
                    .get("sessionStatus")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            ),
            "affects" => serde_json::Value::Bool(affects_session_activity(
                case.input.get("event").unwrap_or(&serde_json::Value::Null),
            )),
            "merge" => {
                let empty = Vec::new();
                let sessions = case
                    .input
                    .get("sessions")
                    .and_then(serde_json::Value::as_array)
                    .unwrap_or(&empty);
                merge_session_activity_snapshots(
                    case.input
                        .get("current")
                        .unwrap_or(&serde_json::Value::Null),
                    sessions,
                )
            }
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
