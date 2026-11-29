use modus_ui_contracts::{branch_menu_groups, branch_name_from_value};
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
fn branch_menu_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/branch-menu.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 7);
    for case in fixture.cases {
        let actual = if case.operation == "groups" {
            serde_json::Value::Array(branch_menu_groups(
                case.input["locals"].as_array().expect("locals"),
                case.input["remotes"].as_array().expect("remotes"),
                case.input["current"].as_str(),
                case.input["busy"].as_str(),
            ))
        } else {
            branch_name_from_value(case.input["value"].as_str().unwrap_or_default())
                .map_or(serde_json::Value::Null, serde_json::Value::String)
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
