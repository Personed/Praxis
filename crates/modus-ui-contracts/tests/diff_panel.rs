use modus_ui_contracts::{CHANGE_SCOPES, change_scope_meta, preview_request_key};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: Value,
    expected: Value,
}

#[test]
fn diff_panel_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/diff-panel.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 5);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "scopes" => serde_json::Value::Array(
                CHANGE_SCOPES
                    .iter()
                    .map(|scope| serde_json::Value::String((*scope).to_string()))
                    .collect(),
            ),
            "scopeMeta" => change_scope_meta(case.input["scope"].as_str().unwrap_or_default()),
            "previewKey" => serde_json::Value::String(preview_request_key(&case.input)),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
