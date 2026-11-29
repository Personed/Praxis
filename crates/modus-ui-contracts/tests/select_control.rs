use modus_ui_contracts::{
    decode_select_control_value, encode_select_control_value, select_control_model,
};
use serde_json::Value;

#[test]
fn select_control_matches_typescript_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/select-control.cases.json"
    ))
    .expect("valid select control cases");
    let cases = fixture["cases"].as_array().expect("cases array");
    assert_eq!(cases.len(), 13);
    for case in cases {
        let input = &case["input"];
        let actual = match case["kind"].as_str().unwrap() {
            "encode" => Value::String(encode_select_control_value(
                input["value"].as_str().unwrap(),
            )),
            "decode" => Value::String(decode_select_control_value(
                input["value"].as_str().unwrap(),
            )),
            "model" => select_control_model(
                &input["options"],
                &input["groups"],
                input.get("value").and_then(Value::as_str),
                input["placeholder"].as_str().unwrap_or(""),
            ),
            other => panic!("unknown kind {other}"),
        };
        assert_eq!(actual, case["expected"], "case {case}");
    }
}
