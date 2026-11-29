use modus_ui_contracts::{
    approval_action_risk, approval_mode_meta, approval_should_prompt, is_approval_mode,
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
fn approval_model_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/approval-model.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 21);
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "modes" => approval_mode_meta(),
            "risk" => serde_json::Value::String(
                approval_action_risk(input["action"].as_str().unwrap_or("file.write")).to_string(),
            ),
            "prompt" => serde_json::Value::Bool(approval_should_prompt(
                input["mode"].as_str().unwrap_or("request-approval"),
                input["action"].as_str().unwrap_or("file.write"),
                input["dangerous"].as_bool().unwrap_or(false),
            )),
            _ => serde_json::Value::Bool(is_approval_mode(input["value"].as_str().unwrap_or(""))),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
