use modus_ui_contracts::{
    clamp_line, close_settings_navigation, initial_primary_navigation,
    is_session_conversation_visible, move_session_before, navigate_primary,
    normalize_primary_destination, order_sessions, question_prompt_display,
    question_prompt_option_label, restore_primary_navigation,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: Value,
    expected: Value,
}

#[test]
fn shell_state_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/shell-state.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 46);
    for case in fixture.cases {
        let input = &case.input;
        let locale = input["locale"].as_str();
        let question = input.get("question").unwrap_or(&Value::Null);
        let actual = match case.operation.as_str() {
            "normalize" => Value::String(normalize_primary_destination(
                input.get("value").unwrap_or(&Value::Null),
            )),
            "visible" => Value::Bool(is_session_conversation_visible(
                input["destination"].as_str().unwrap_or("direct-messages"),
                input["activeSessionId"].as_str(),
                input["sessionId"].as_str().unwrap_or(""),
            )),
            "initial" => initial_primary_navigation(),
            "navigate" => navigate_primary(
                input.get("current").unwrap_or(&Value::Null),
                input["destination"].as_str().unwrap_or("settings"),
            ),
            "close" => close_settings_navigation(input.get("current").unwrap_or(&Value::Null)),
            "restore" => restore_primary_navigation(
                input.get("current").unwrap_or(&Value::Null),
                input.get("restored").unwrap_or(&Value::Null),
            ),
            "orderSessions" => order_sessions(
                input.get("sessions").unwrap_or(&Value::Null),
                input.get("order").unwrap_or(&Value::Null),
            ),
            "moveBefore" => move_session_before(
                input.get("ids").unwrap_or(&Value::Null),
                input["source"].as_str().unwrap_or(""),
                input["before"].as_str(),
            ),
            "clamp" => Value::from(clamp_line(
                input["line"].as_f64().unwrap_or(1.0),
                input["lineCount"].as_f64().unwrap_or(1.0),
            )),
            "questionDisplay" => question_prompt_display(question, locale),
            _ => Value::String(question_prompt_option_label(
                question,
                input["label"].as_str().unwrap_or(""),
                locale,
            )),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
