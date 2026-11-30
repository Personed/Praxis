use modus_ui_contracts::commit_decorations;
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
    expected: Value,
}

#[test]
fn commit_decorations_match_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/commit-decorations.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 6);
    for case in fixture.cases {
        let refs = case.input["refs"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|value| value.as_str().map(str::to_string))
            .collect::<Vec<_>>();
        assert_eq!(
            serde_json::to_value(commit_decorations(&refs)).unwrap(),
            case.expected,
            "{}",
            case.name
        );
    }
}
