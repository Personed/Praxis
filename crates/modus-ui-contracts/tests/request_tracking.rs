use modus_ui_contracts::{latest_pending_permission_request, latest_pending_question_request};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}

#[derive(Debug, Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: Input,
    expected: serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct Input {
    #[serde(default)]
    events: Vec<serde_json::Value>,
}

#[test]
fn request_tracking_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/request-tracking.cases.json");
    let fixture: Fixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "permission" => latest_pending_permission_request(&case.input.events),
            "question" => latest_pending_question_request(&case.input.events),
            operation => panic!("unknown operation {operation}"),
        }
        .unwrap_or(serde_json::Value::Null);
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
