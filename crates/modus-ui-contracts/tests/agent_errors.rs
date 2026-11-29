use modus_ui_contracts::describe_agent_error;
use serde::Deserialize;
use serde_json::Value;
#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    input: Value,
    expected: String,
}
#[test]
fn agent_errors_match_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/agent-errors.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 8);
    for case in fixture.cases {
        assert_eq!(
            describe_agent_error(
                case.input["value"].as_str().unwrap_or(""),
                case.input["locale"].as_str()
            ),
            case.expected,
            "{}",
            case.name
        );
    }
}
