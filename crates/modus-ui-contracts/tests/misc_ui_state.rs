use modus_ui_contracts::{begin_resize_gesture, end_resize_gesture, trim_incomplete_trailing_tag};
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
#[test]
fn misc_ui_state_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/misc-ui-state.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        if case.operation == "trim-tag" {
            assert_eq!(
                serde_json::json!(trim_incomplete_trailing_tag(
                    case.input
                        .get("html")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("")
                )),
                case.expected,
                "{}",
                case.name
            );
            continue;
        }
        let mut state = case.input.clone();
        if case.operation == "resize-begin" {
            begin_resize_gesture(&mut state)
        } else {
            end_resize_gesture(&mut state)
        }
        assert_eq!(state, case.expected, "{}", case.name);
    }
}
