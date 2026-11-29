use modus_ui_contracts::criterion_evidence_status;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    input: serde_json::Value,
    expected: String,
}

fn strings(value: &serde_json::Value) -> Vec<String> {
    value
        .as_array()
        .expect("array")
        .iter()
        .filter_map(|item| item.as_str().map(str::to_string))
        .collect()
}

#[test]
fn criterion_evidence_matches_shared_typescript_fixture() {
    let raw =
        include_str!("../../../apps/desktop/ui-contracts/agent/criterion-evidence.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 11);
    for case in fixture.cases {
        assert_eq!(
            criterion_evidence_status(
                case.input["status"].as_str().unwrap_or_default(),
                case.input["evidence"].as_array().expect("evidence"),
                &strings(&case.input["requiredCheckKinds"]),
                case.input["currentWorkspaceRevision"].as_str(),
            ),
            case.expected,
            "{}",
            case.name
        );
    }
}
