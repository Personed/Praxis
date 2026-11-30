use modus_ui_contracts::{
    compare_model_config, model_matches_filter, model_matches_query,
    normalize_provider_search_value, provider_matches_query, provider_status,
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
fn provider_catalog_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/provider-catalog.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 12);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "providerStatus" => Value::String(provider_status(&case.input["provider"]).to_string()),
            "normalize" => Value::String(normalize_provider_search_value(
                case.input["value"].as_str().unwrap(),
            )),
            "providerQuery" => Value::Bool(provider_matches_query(
                &case.input["provider"],
                case.input["query"].as_str().unwrap(),
            )),
            "compareModels" => {
                serde_json::json!(compare_model_config(&case.input["a"], &case.input["b"]))
            }
            "modelFilter" => Value::Bool(model_matches_filter(
                &case.input["model"],
                case.input["filter"].as_str().unwrap(),
            )),
            "modelQuery" => Value::Bool(model_matches_query(
                &case.input["model"],
                case.input["query"].as_str().unwrap(),
            )),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
