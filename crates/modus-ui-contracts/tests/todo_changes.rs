use modus_ui_contracts::detect_todo_changes;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[test]
fn todo_changes_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/todo-changes.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        assert_eq!(
            serde_json::json!(detect_todo_changes(
                case.input
                    .get("previous")
                    .and_then(|v| v.as_array())
                    .unwrap(),
                case.input.get("next").and_then(|v| v.as_array()).unwrap()
            )),
            case.expected,
            "{}",
            case.name
        );
    }
}
