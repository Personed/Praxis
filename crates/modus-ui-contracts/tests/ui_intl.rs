use modus_ui_contracts::{format_ui_compact_age, format_ui_relative_time};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    kind: String,
    input: Value,
    expected: String,
}

#[test]
fn ui_intl_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/ui-intl.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 336);
    for case in fixture.cases {
        let elapsed = case.input["elapsedMs"].as_f64().unwrap();
        let locale = case.input["locale"].as_str();
        let actual = match case.kind.as_str() {
            "compact" => format_ui_compact_age(elapsed, locale),
            "relative" => format_ui_relative_time(
                elapsed,
                locale,
                case.input["maxUnit"].as_str().unwrap_or("week"),
            ),
            other => panic!("unknown case kind {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
