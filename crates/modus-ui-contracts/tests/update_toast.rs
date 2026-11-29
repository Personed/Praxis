use modus_ui_contracts::update_toast_content;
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
fn update_toast_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/update-toast.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 11);
    for case in fixture.cases {
        assert_eq!(
            update_toast_content(&case.input["state"]),
            case.expected,
            "{}",
            case.name
        );
    }
}
