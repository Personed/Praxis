use modus_ui_contracts::add_design_element_to_draft;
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
fn design_element_draft_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/design-element-draft.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        assert_eq!(
            add_design_element_to_draft(
                case.input.get("draft").unwrap_or(&serde_json::Value::Null),
                case.input.get("event").unwrap_or(&serde_json::Value::Null),
            ),
            case.expected,
            "{}",
            case.name
        );
    }
}
