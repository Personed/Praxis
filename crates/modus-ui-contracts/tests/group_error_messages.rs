use modus_ui_contracts::{describe_group_error, group_error_message};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    kind: String,
    input: Value,
    expected: String,
}

#[test]
fn group_error_messages_match_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/group-error-messages.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 105);
    for case in fixture.cases {
        let locale = case.input["locale"].as_str();
        let actual = match case.kind.as_str() {
            "message" => group_error_message(case.input["code"].as_str().unwrap(), locale),
            "describe" => describe_group_error(case.input["text"].as_str().unwrap(), locale),
            other => panic!("unknown case kind {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
