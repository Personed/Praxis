use modus_ui_contracts::decode_group_error_message;
use serde::Deserialize;
#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    input: String,
    expected: serde_json::Value,
}
#[test]
fn group_errors_match_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/group-errors.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        assert_eq!(
            decode_group_error_message(&case.input),
            case.expected,
            "{}",
            case.name
        );
    }
}
