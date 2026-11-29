use modus_ui_contracts::{
    can_submit_chat_composer, can_submit_prompt_for_session, plan_source_projection,
    turn_model_for_pane,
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

fn string<'a>(input: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    input.get(key).and_then(serde_json::Value::as_str)
}

#[test]
fn chat_submit_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/chat-submit.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "turn-model" => serde_json::json!(turn_model_for_pane(
                string(input, "defaultModel").unwrap_or(""),
                string(input, "sessionModel"),
            )),
            "prompt-submit" => serde_json::json!(can_submit_prompt_for_session(
                input
                    .get("workspace")
                    .is_some_and(|workspace| !workspace.is_null()),
                string(input, "sessionWorkspaceId").unwrap_or(""),
                string(input, "modelId"),
            )),
            "composer-submit" => serde_json::json!(can_submit_chat_composer(input)),
            "plan-source" => {
                plan_source_projection(input.get("plan").unwrap_or(&serde_json::Value::Null))
            }
            other => panic!("unknown operation {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
