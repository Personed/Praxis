use modus_ui_contracts::{build_plan_message, match_system_language, resolve_ui_language};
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

fn strings(value: &serde_json::Value) -> Vec<String> {
    value
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|entry| entry.as_str().map(str::to_string))
        .collect()
}

#[test]
fn ui_language_and_plan_message_match_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/ui-language-plan.cases.json"
    ))
    .expect("fixture");
    assert_eq!(fixture.cases.len(), 17);
    for case in fixture.cases {
        let input = &case.input;
        let locales = strings(&input["systemLocales"]);
        let actual = match case.operation.as_str() {
            "match-language" => match_system_language(&locales),
            "resolve-language" => {
                resolve_ui_language(input["preference"].as_str().unwrap_or("system"), &locales)
            }
            _ => serde_json::Value::String(build_plan_message(&input["plan"])),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
