use modus_ui_contracts::{
    ProviderModelGroupText, approval_project_label, approval_project_tabs,
    group_provider_models_with_text,
};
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
fn settings_pure_models_match_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/settings-pure-models.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 7);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "providerGroups" => {
                let models = case.input["models"].as_array().unwrap();
                let group_texts: Vec<ProviderModelGroupText> =
                    serde_json::from_value(case.input["groupTexts"].clone()).unwrap();
                Value::Array(group_provider_models_with_text(models, &group_texts))
            }
            "projectLabel" => Value::String(approval_project_label(
                case.input["rootPath"].as_str().unwrap(),
                case.input["fallback"].as_str().unwrap(),
            )),
            "projectTabs" => Value::Array(approval_project_tabs(
                case.input["cwd"].as_str(),
                case.input["workspaces"].as_array().unwrap(),
                case.input["fallback"].as_str().unwrap(),
            )),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
