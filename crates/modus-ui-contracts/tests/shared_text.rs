use modus_ui_contracts::{main_text, modus_text};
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
fn shared_text_matches_fixture() {
    let f: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/shared-text.cases.json"
    ))
    .unwrap();
    assert_eq!(f.cases.len(), 7);
    for c in f.cases {
        let i = &c.input;
        let vars = i.get("vars");
        let actual = if c.operation == "main" {
            main_text(i["key"].as_str().unwrap_or(""), i["locale"].as_str(), vars)
        } else {
            modus_text(i["key"].as_str().unwrap_or(""), i["locale"].as_str(), vars)
        };
        assert_eq!(serde_json::Value::String(actual), c.expected, "{}", c.name)
    }
}
