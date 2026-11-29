use modus_ui_contracts::{
    is_subagent_session_live, is_subagent_session_working, subagent_activity_label, subagent_color,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct SubagentFixture {
    version: u32,
    cases: Vec<SubagentCase>,
}

#[derive(Debug, Deserialize)]
struct SubagentCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[test]
fn subagent_ui_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/subagent-ui.cases.json");
    let fixture: SubagentFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "live" => serde_json::Value::Bool(is_subagent_session_live(
                case.input
                    .get("status")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )),
            "working" => serde_json::Value::Bool(is_subagent_session_working(
                case.input
                    .get("status")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )),
            "color" => serde_json::Value::String(
                subagent_color(
                    case.input
                        .get("id")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or(""),
                )
                .to_string(),
            ),
            "activity" => {
                let activity = case.input.get("activity").filter(|value| !value.is_null());
                serde_json::Value::String(subagent_activity_label(
                    case.input
                        .get("status")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or(""),
                    activity,
                ))
            }
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
