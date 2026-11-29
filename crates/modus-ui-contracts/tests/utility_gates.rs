use modus_ui_contracts::{group_provider_models, has_live_files_watch, should_skip_pdf_refit};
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
fn utility_gates_match_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/utility-gates.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 8);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "models" => serde_json::Value::Array(group_provider_models(
                case.input["models"].as_array().expect("models"),
                &case.input["labels"],
            )),
            "watch" => serde_json::Value::Bool(has_live_files_watch(
                case.input["watch"].as_bool().unwrap_or(false),
                case.input["unwatch"].as_bool().unwrap_or(false),
                case.input["onChanged"].as_bool().unwrap_or(false),
            )),
            _ => serde_json::Value::Bool(should_skip_pdf_refit(
                case.input["lastFitWidth"].as_f64().expect("last"),
                case.input["fitWidth"].as_f64().expect("fit"),
                case.input["epsilon"].as_f64().expect("epsilon"),
            )),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
