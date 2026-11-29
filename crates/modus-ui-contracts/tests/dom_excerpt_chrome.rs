use modus_ui_contracts::{
    add_to_chat_shortcut, add_to_chat_widget_position, normalize_excerpt_text, page_locator,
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
fn dom_excerpt_chrome_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/dom-excerpt-chrome.cases.json"
    ))
    .expect("fixture");
    assert_eq!(fixture.cases.len(), 10);
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "shortcut" => serde_json::Value::String(
                add_to_chat_shortcut(input["platform"].as_str().unwrap_or("")).to_string(),
            ),
            "normalize" => serde_json::Value::String(normalize_excerpt_text(
                input["text"].as_str().unwrap_or(""),
            )),
            "position" => add_to_chat_widget_position(
                input["left"].as_f64().unwrap_or(0.0),
                input["top"].as_f64().unwrap_or(0.0),
                input["viewportWidth"].as_f64().unwrap_or(0.0),
            ),
            _ => serde_json::Value::String(page_locator(input["page"].as_str())),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
