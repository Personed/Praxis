use modus_ui_contracts::{settings_plural_text, settings_text, shell_text};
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
fn shell_settings_text_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/shell-settings-text.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 43);
    for case in fixture.cases {
        let input = &case.input;
        let locale = input["locale"].as_str();
        let vars = input.get("vars");
        let actual = match case.operation.as_str() {
            "shell" => shell_text(input["key"].as_str().unwrap_or(""), locale, vars),
            "settings" => settings_text(input["key"].as_str().unwrap_or(""), locale, vars),
            _ => settings_plural_text(
                input["base"].as_str().unwrap_or(""),
                input["count"].as_i64().unwrap_or(0),
                locale,
                vars,
            ),
        };
        assert_eq!(
            serde_json::Value::String(actual),
            case.expected,
            "{}",
            case.name
        );
    }
}
