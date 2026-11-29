use modus_ui_contracts::{
    group_agent_working_label, group_member_card_text, group_model_chip_text,
    group_model_count_label, group_room_label, group_status_label, group_waiting_for_agent_label,
    thinking_state_key_from_live,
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
fn group_i18n_labels_match_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/group-i18n-labels.cases.json"
    ))
    .expect("fixture");
    assert_eq!(fixture.cases.len(), 28);
    for case in fixture.cases {
        let input = &case.input;
        let locale = input["locale"].as_str();
        let actual = match case.operation.as_str() {
            "room" => group_room_label(input["key"].as_str().unwrap_or(""), locale),
            "waiting" => {
                group_waiting_for_agent_label(input["name"].as_str().unwrap_or(""), locale)
            }
            "working" => group_agent_working_label(
                &input["names"]
                    .as_array()
                    .expect("names")
                    .iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect::<Vec<_>>(),
                locale,
            ),
            "state" => thinking_state_key_from_live(input).to_string(),
            "status" => group_status_label(input["key"].as_str().unwrap_or(""), locale),
            "member" => group_member_card_text(input["key"].as_str().unwrap_or(""), locale),
            "chip" => group_model_chip_text(input["key"].as_str().unwrap_or(""), locale),
            _ => group_model_count_label(input["count"].as_f64().unwrap_or(0.0), locale),
        };
        assert_eq!(
            serde_json::Value::String(actual),
            case.expected,
            "{}",
            case.name
        );
    }
}
