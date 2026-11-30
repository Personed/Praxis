use modus_ui_contracts::format_clock_core;
use serde_json::Value;

#[test]
fn format_clock_matches_typescript_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/format-clock.cases.json"
    ))
    .expect("valid clock cases");
    let cases = fixture["cases"].as_array().expect("cases array");
    assert_eq!(cases.len(), 38);
    for case in cases {
        let input = &case["input"];
        let actual = format_clock_core(
            input["ms"].as_i64().unwrap(),
            input["startOfTodayMs"].as_i64().unwrap(),
            input["locale"].as_str(),
            input["timeZone"].as_str().unwrap(),
            input["hourCycle"].as_str(),
        );
        assert_eq!(actual, case["expected"], "case {}", input["name"]);
    }
}

#[test]
fn invalid_and_zero_clock_values_are_empty() {
    assert_eq!(format_clock_core(0, 0, None, "UTC", Some("h23")), "");
}
