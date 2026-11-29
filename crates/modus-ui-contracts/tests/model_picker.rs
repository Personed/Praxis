use modus_ui_contracts::build_model_picker_groups;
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
fn model_picker_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/model-picker.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let models = case.input.get("models").and_then(|v| v.as_array()).unwrap();
        let saved = case.input.get("savedModelId").and_then(|v| v.as_str());
        assert_eq!(
            build_model_picker_groups(models, saved),
            case.expected,
            "{}",
            case.name
        );
    }
}
