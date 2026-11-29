use modus_ui_contracts::{
    hex_luminance, normalize_provider_logo_key, provider_logo_color, provider_logo_fallback_label,
    resolve_provider_logo, resolve_provider_logo_fill,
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

fn strings(value: &serde_json::Value) -> Vec<String> {
    value
        .as_array()
        .expect("array")
        .iter()
        .filter_map(|item| item.as_str().map(str::to_string))
        .collect()
}

#[test]
fn provider_logo_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/provider-logo.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 17);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "normalize" => serde_json::json!(normalize_provider_logo_key(
                case.input["value"].as_str().unwrap_or_default()
            )),
            "resolve" => resolve_provider_logo(
                &strings(&case.input["available"]),
                case.input["provider"].as_str().unwrap_or_default(),
                case.input["name"].as_str(),
            )
            .map_or(serde_json::Value::Null, serde_json::Value::String),
            "fallback" => serde_json::json!(provider_logo_fallback_label(
                case.input["provider"].as_str().unwrap_or_default(),
                case.input["name"].as_str(),
            )),
            "luminance" => hex_luminance(case.input["color"].as_str().unwrap_or_default())
                .map_or(serde_json::Value::Null, |value| serde_json::json!(value)),
            "fill" => serde_json::json!(resolve_provider_logo_fill(
                case.input["color"].as_str().unwrap_or_default()
            )),
            "color" => serde_json::json!(provider_logo_color(
                case.input["provider"].as_str().unwrap_or_default(),
                case.input["logoKey"].as_str().unwrap_or_default(),
            )),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
