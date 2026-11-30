use modus_ui_contracts::{diff_target_for_scope, normalize_diff_path};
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
fn diff_target_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/diff-target.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 12);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "target" => serde_json::to_value(diff_target_for_scope(
                case.input["scope"].as_str().unwrap(),
                case.input["sessionId"].as_str(),
                case.input["commit"].as_str(),
                case.input["base"].as_str(),
            ))
            .unwrap(),
            "normalize" => {
                serde_json::Value::String(normalize_diff_path(case.input["path"].as_str()))
            }
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
