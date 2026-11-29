use modus_ui_contracts::{is_group_integration_preview, is_group_integration_record};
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
    expected: bool,
}

#[test]
fn group_integration_validation_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/group-integration.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 39);
    for case in fixture.cases {
        let value = &case.input["value"];
        let actual = if case.operation == "preview" {
            is_group_integration_preview(value)
        } else {
            is_group_integration_record(value)
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
