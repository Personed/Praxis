use modus_ui_contracts::{
    lookup_model, model_identity_label, model_thinking_options, selected_thinking_label,
    selected_thinking_option,
};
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
fn model_thinking_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/model-thinking.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 10);
    for case in fixture.cases {
        let model = &case.input["model"];
        let actual = match case.operation.as_str() {
            "lookup" => lookup_model(
                case.input["models"].as_array().expect("models"),
                case.input["modelId"].as_str(),
            )
            .cloned()
            .unwrap_or(serde_json::Value::Null),
            "options" => serde_json::Value::Array(model_thinking_options(model)),
            "selected" => selected_thinking_option(model),
            "label" => serde_json::Value::String(selected_thinking_label(model)),
            _ => serde_json::Value::String(model_identity_label(model)),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
