use modus_ui_contracts::managed_process_elapsed;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    ms: f64,
    expected: String,
}

#[test]
fn managed_process_elapsed_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/managed-process.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 7);
    for case in fixture.cases {
        assert_eq!(
            managed_process_elapsed(case.ms),
            case.expected,
            "{}",
            case.name
        );
    }
}
