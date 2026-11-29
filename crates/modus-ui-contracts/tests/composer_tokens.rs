use modus_ui_contracts::{composer_token_content, composer_token_meta, skill_token_content};
use serde_json::Value;

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/composer-tokens.cases.json"
    ))
    .expect("valid composer token cases")
}

#[test]
fn matches_shared_composer_token_cases() {
    let fixture = fixture();
    let cases = fixture["cases"].as_array().expect("cases array");
    assert_eq!(cases.len(), 33);
    for case in cases {
        let actual = match case["kind"].as_str().expect("kind") {
            "meta" => composer_token_meta(&case["input"]),
            "skill" => skill_token_content(case["input"]["name"].as_str().expect("skill name")),
            other => panic!("unknown case kind {other}"),
        };
        assert_eq!(actual, case["expected"], "case {}", case["input"]);
    }
}

#[test]
fn exposes_design_accent_colors_for_token_content() {
    let item = serde_json::json!({
        "type": "design-element",
        "element": {
            "label": "fallback",
            "tagName": "button",
            "componentName": "Button",
            "color": "#ff0000"
        }
    });
    assert_eq!(composer_token_content(&item)["color"], "#ff0000");
    assert_eq!(composer_token_meta(&item).get("color"), None);
}
