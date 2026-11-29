use modus_ui_contracts::model_chip_class;
use serde_json::Value;

#[test]
fn model_chip_classes_match_typescript_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/model-chip-style.cases.json"
    ))
    .expect("valid model chip cases");
    let cases = fixture["cases"].as_array().expect("cases array");
    assert_eq!(cases.len(), 5);
    for case in cases {
        let actual = model_chip_class(case["input"].as_str().unwrap_or(""));
        if case["expected"].is_null() {
            assert_eq!(actual, None, "case {}", case["input"]);
        } else {
            assert_eq!(
                actual,
                Some(case["expected"].as_str().unwrap()),
                "case {}",
                case["input"]
            );
        }
    }
}
