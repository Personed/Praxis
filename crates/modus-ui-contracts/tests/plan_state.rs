use modus_ui_contracts::{effective_build_status, normalize_plan};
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
fn plan_state_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/plan-state.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 6);
    for case in fixture.cases {
        let actual = if case.operation == "normalize" {
            normalize_plan(&case.input["plan"])
        } else {
            effective_build_status(
                &case.input["plan"],
                case.input["sessionWorking"].as_bool().unwrap_or(false),
            )
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
