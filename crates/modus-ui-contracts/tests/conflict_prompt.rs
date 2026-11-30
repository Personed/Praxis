use modus_ui_contracts::conflict_resolution_prompt;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    #[serde(rename = "parentCwd")]
    parent_cwd: Option<String>,
    session: Value,
    expected: String,
}

#[test]
fn conflict_resolution_prompt_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/conflict-resolution-prompt.cases.json"
    ))
    .unwrap();
    for case in fixture.cases {
        assert_eq!(
            conflict_resolution_prompt(&case.session, case.parent_cwd.as_deref()),
            case.expected,
            "{}",
            case.name
        );
    }
}
