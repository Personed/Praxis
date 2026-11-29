use modus_ui_contracts::{
    AgentDialogContext, AgentDialogDraft, agent_dialog_error, needs_profile_generation,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct AgentDialogFixture {
    version: u32,
    cases: Vec<AgentDialogCase>,
}

#[derive(Debug, Deserialize)]
struct AgentDialogCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct ErrorInput {
    draft: AgentDialogDraft,
    context: AgentDialogContext,
}

#[derive(Debug, Deserialize)]
struct ProfileInput {
    instructions: String,
    custom: bool,
}

#[test]
fn agent_dialog_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agents/agent-dialog.cases.json");
    let fixture: AgentDialogFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        match case.operation.as_str() {
            "error" => {
                let input: ErrorInput =
                    serde_json::from_value(case.input).expect("deserialize error input");
                let actual = agent_dialog_error(&input.draft, &input.context)
                    .map_or(serde_json::Value::Null, |message| {
                        serde_json::Value::String(message.to_string())
                    });
                assert_eq!(actual, case.expected, "{}", case.name);
            }
            "profile" => {
                let input: ProfileInput =
                    serde_json::from_value(case.input).expect("deserialize profile input");
                let actual = serde_json::Value::Bool(needs_profile_generation(
                    &input.instructions,
                    input.custom,
                ));
                assert_eq!(actual, case.expected, "{}", case.name);
            }
            operation => panic!("unknown operation {operation}"),
        }
    }
}
