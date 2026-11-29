use modus_ui_contracts::{format_run_elapsed, format_work_status_elapsed};
use serde::Deserialize;
#[derive(Deserialize)]
struct Fixture {
    version: u32,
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
fn elapsed_format_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/elapsed-format.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let actual = if case.operation == "run" {
            format_run_elapsed(
                case.input["end"].as_f64().unwrap(),
                case.input["start"].as_f64().unwrap(),
            )
        } else {
            format_work_status_elapsed(case.input["seconds"].as_f64().unwrap())
        };
        assert_eq!(actual, case.expected.as_str().unwrap(), "{}", case.name);
    }
}
