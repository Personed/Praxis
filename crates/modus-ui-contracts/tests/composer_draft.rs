use modus_ui_contracts::{
    add_context_item_to_draft, add_design_annotation_to_draft, create_empty_chat_composer_draft,
};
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
fn composer_draft_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/composer-draft.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "empty" => create_empty_chat_composer_draft(),
            "add-context" => add_context_item_to_draft(
                case.input.get("draft").unwrap_or(&serde_json::Value::Null),
                case.input.get("item").unwrap_or(&serde_json::Value::Null),
            ),
            "add-annotation" => add_design_annotation_to_draft(
                case.input.get("draft").unwrap_or(&serde_json::Value::Null),
                case.input.get("event").unwrap_or(&serde_json::Value::Null),
            ),
            other => panic!("unknown operation {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
