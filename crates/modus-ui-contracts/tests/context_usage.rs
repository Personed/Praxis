use modus_ui_contracts::{clamp_percent, context_usage_percent, format_usage_percent};
use serde::Deserialize;
#[derive(Deserialize)]
struct Fixture {
    version: u32,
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
fn context_usage_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/context-usage.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "percent" => context_usage_percent(case.input.get("usage"))
                .map_or(serde_json::Value::Null, |v| serde_json::json!(v)),
            "format" => serde_json::json!(format_usage_percent(
                case.input.get("value").and_then(|v| v.as_f64())
            )),
            "clamp" => serde_json::json!(clamp_percent(
                case.input.get("value").and_then(|v| v.as_f64())
            )),
            op => panic!("unknown operation {op}"),
        };
        if actual.is_number() && case.expected.is_number() {
            assert_eq!(actual.as_f64(), case.expected.as_f64(), "{}", case.name);
        } else {
            assert_eq!(actual, case.expected, "{}", case.name);
        }
    }
}
