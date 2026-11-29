use modus_ui_contracts::{clip_fade_clipped, scroll_fade_edges, ui_icon_size, ui_icon_stroke};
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
fn scroll_fade_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/scroll-fade.cases.json"
    ))
    .expect("fixture");
    assert_eq!(fixture.cases.len(), 9);
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "clip" => serde_json::Value::Bool(clip_fade_clipped(
                input["scrollHeight"].as_f64().unwrap_or(0.0),
                input["clientHeight"].as_f64().unwrap_or(0.0),
            )),
            "edges" => scroll_fade_edges(
                input["scrollTop"].as_f64().unwrap_or(0.0),
                input["scrollHeight"].as_f64().unwrap_or(0.0),
                input["clientHeight"].as_f64().unwrap_or(0.0),
            ),
            "size" => serde_json::json!(ui_icon_size(input["name"].as_str().unwrap_or(""))),
            _ => serde_json::json!(ui_icon_stroke(input["name"].as_str().unwrap_or(""))),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
