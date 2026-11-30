use modus_ui_contracts::visible_subagent_prompt;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    text: String,
    expected: String,
}

#[test]
fn visible_subagent_prompt_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/subagent-prompt.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 5);
    for case in fixture.cases {
        assert_eq!(
            visible_subagent_prompt(&case.text),
            case.expected,
            "{}",
            case.name
        );
    }
}
