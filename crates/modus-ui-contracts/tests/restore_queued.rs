use modus_ui_contracts::restore_queued_to_draft;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[test]
fn restore_queued_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/restore-queued.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 5);
    for case in fixture.cases {
        let actual = restore_queued_to_draft(
            &case.input["draft"],
            case.input["restored"].as_array().expect("restored"),
            case.input["idBase"].as_u64().expect("id base"),
        );
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
