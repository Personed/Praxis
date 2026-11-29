use modus_ui_contracts::{member_label_text, member_labels};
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
fn member_labels_match_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/member-labels.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 7);
    for case in fixture.cases {
        let actual = if case.operation == "labels" {
            member_labels(case.input["members"].as_array().expect("members"))
        } else {
            serde_json::Value::String(member_label_text(&case.input["label"]))
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
