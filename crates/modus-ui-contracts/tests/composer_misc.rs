use modus_ui_contracts::{cycle_composer_mode, is_pickable_model, queued_prompt_preview};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    #[serde(rename = "cycleCases")]
    cycle_cases: Vec<TextCase>,
    #[serde(rename = "queueCases")]
    queue_cases: Vec<TextCase>,
    #[serde(rename = "pickableCases")]
    pickable_cases: Vec<PickableCase>,
}

#[derive(Deserialize)]
struct TextCase {
    name: String,
    input: String,
    expected: String,
}

#[derive(Deserialize)]
struct PickableCase {
    name: String,
    models: Vec<Value>,
    #[serde(rename = "modelId")]
    model_id: String,
    expected: bool,
}

#[test]
fn composer_misc_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/composer-misc.cases.json"
    ))
    .unwrap();
    for case in fixture.cycle_cases {
        assert_eq!(
            cycle_composer_mode(&case.input),
            case.expected,
            "{}",
            case.name
        );
    }
    for case in fixture.queue_cases {
        assert_eq!(
            queued_prompt_preview(&case.input),
            case.expected,
            "{}",
            case.name
        );
    }
    for case in fixture.pickable_cases {
        assert_eq!(
            is_pickable_model(&case.models, &case.model_id),
            case.expected,
            "{}",
            case.name
        );
    }
}
