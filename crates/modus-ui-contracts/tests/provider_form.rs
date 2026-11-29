use modus_ui_contracts::{
    detect_thinking_preset, key_value_rows_to_record, parse_positive_integer,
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
fn provider_form_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/provider-form.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 14);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "rows" => key_value_rows_to_record(case.input["rows"].as_array().expect("rows")),
            "positive-int" => parse_positive_integer(case.input["value"].as_str())
                .map_or(serde_json::Value::Null, |value| serde_json::json!(value)),
            "thinking-preset" => serde_json::Value::String(
                detect_thinking_preset(case.input.get("map").filter(|value| !value.is_null()))
                    .to_string(),
            ),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
