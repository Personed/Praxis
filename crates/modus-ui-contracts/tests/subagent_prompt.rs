use modus_ui_contracts::visible_subagent_prompt;
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct SubagentPromptFixture {
    version: u32,
    cases: Vec<SubagentPromptCase>,
}

#[derive(Debug, Deserialize)]
struct SubagentPromptCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: String,
}

#[test]
fn subagent_prompt_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/subagent-prompt.cases.json");
    let fixture: SubagentPromptFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        assert_eq!(case.operation, "visible", "{}", case.name);
        let actual = visible_subagent_prompt(
            case.input
                .get("text")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(""),
        );
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
