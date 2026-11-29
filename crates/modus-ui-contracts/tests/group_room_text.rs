use modus_ui_contracts::{
    files_search_plural_text, files_search_text, group_plural_text, group_text,
    is_legacy_waiting_for_you_body, localize_group_status_body, match_group_status_body,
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
fn group_room_text_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/group-room-text.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 51);
    for case in fixture.cases {
        let input = &case.input;
        let locale = input["locale"].as_str();
        let vars = input.get("vars");
        let body = input["body"].as_str().unwrap_or("");
        let actual = match case.operation.as_str() {
            "groupText" => Value::String(group_text(
                input["key"].as_str().unwrap_or(""),
                locale,
                vars,
            )),
            "groupPlural" => Value::String(group_plural_text(
                input["base"].as_str().unwrap_or(""),
                input["count"].as_i64().unwrap_or(0),
                locale,
                vars,
            )),
            "filesText" => Value::String(files_search_text(
                input["key"].as_str().unwrap_or(""),
                locale,
                vars,
            )),
            "filesPlural" => Value::String(files_search_plural_text(
                input["base"].as_str().unwrap_or(""),
                input["count"].as_i64().unwrap_or(0),
                locale,
                vars,
            )),
            "matchStatus" => match_group_status_body(body),
            "localizeStatus" => Value::String(localize_group_status_body(body, locale)),
            _ => Value::Bool(is_legacy_waiting_for_you_body(body)),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
