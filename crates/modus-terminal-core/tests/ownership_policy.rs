use modus_terminal_core::ownership_policy::{TerminalOwnershipInput, decide_terminal_ownership};
use serde_json::Value;

#[test]
fn terminal_ownership_matches_committed_vectors() {
    let fixture: Value = serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/tests/fixtures/terminal-ownership.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let input = TerminalOwnershipInput {
            terminal_session_id: case["terminalSessionId"].as_str().map(str::to_owned),
            terminal_origin: case["terminalOrigin"].as_str().unwrap().to_owned(),
            terminal_workspace_id: case["terminalWorkspaceId"].as_str().unwrap().to_owned(),
            context_session_id: case["contextSessionId"].as_str().map(str::to_owned),
            context_workspace_id: case["contextWorkspaceId"].as_str().unwrap().to_owned(),
        };
        assert_eq!(
            decide_terminal_ownership(&input).allowed,
            case["allowed"].as_bool().unwrap(),
            "{case}"
        );
    }
}
