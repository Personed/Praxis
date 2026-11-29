use modus_ui_contracts::{describe_tool_call, edit_diff, has_pending_downloaded_update};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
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
fn permission_update_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/permission-update.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 30);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "editDiff" => serde_json::Value::String(edit_diff(&case.input)),
            "describe" => describe_tool_call(
                case.input["toolName"].as_str().unwrap_or(""),
                &case.input["input"],
            ),
            _ => serde_json::Value::Bool(has_pending_downloaded_update(&case.input)),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
