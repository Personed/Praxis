use modus_ui_contracts::{retry_status_info, retry_status_working_suffix};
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
    expected: String,
}

#[test]
fn retry_status_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/retry-status.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 5);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "retryStatusInfo" => retry_status_info(
                case.input["nextAt"].as_f64().unwrap(),
                case.input["now"].as_f64().unwrap(),
                case.input["attempt"].as_u64().unwrap() as u32,
                case.input["maxAttempts"].as_u64().unwrap() as u32,
            ),
            "retryStatusWorkingSuffix" => {
                retry_status_working_suffix(case.input["info"].as_str().unwrap())
            }
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
