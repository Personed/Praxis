use modus_ui_contracts::{filter_settings_nav, group_settings_nav};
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
fn settings_nav_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/settings-nav.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 5);
    for case in fixture.cases {
        let actual = if case.operation == "filter" {
            serde_json::Value::Array(filter_settings_nav(
                case.input["items"].as_array().expect("items"),
                case.input["query"].as_str().expect("query"),
            ))
        } else {
            serde_json::Value::Array(group_settings_nav(
                case.input["items"].as_array().expect("items"),
                case.input["groups"].as_array().expect("groups"),
            ))
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
