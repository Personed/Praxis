use modus_ui_contracts::{
    can_scroll, distance_from_bottom, should_auto_follow, should_pin_on_end,
    should_show_scroll_to_latest,
};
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
fn n(input: &serde_json::Value, key: &str) -> f64 {
    input
        .get(key)
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(0.0)
}
fn b(input: &serde_json::Value, key: &str) -> bool {
    input
        .get(key)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}
#[test]
fn auto_scroll_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/auto-scroll.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "distance" => serde_json::json!(distance_from_bottom(
                n(&case.input, "scrollHeight"),
                n(&case.input, "clientHeight"),
                n(&case.input, "scrollTop")
            )),
            "can-scroll" => serde_json::json!(can_scroll(
                n(&case.input, "scrollHeight"),
                n(&case.input, "clientHeight")
            )),
            "show-latest" => serde_json::json!(should_show_scroll_to_latest(
                n(&case.input, "distance"),
                n(&case.input, "viewportHeight")
            )),
            "auto-follow" => serde_json::json!(should_auto_follow(
                b(&case.input, "working"),
                b(&case.input, "userScrolled")
            )),
            "pin-end" => serde_json::json!(should_pin_on_end(
                b(&case.input, "wasWorking"),
                b(&case.input, "working"),
                b(&case.input, "userScrolled")
            )),
            other => panic!("unknown operation {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
