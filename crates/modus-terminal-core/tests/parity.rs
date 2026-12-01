//! Parity with `apps/desktop/src/main/terminal/terminal-summary.ts`.

use modus_terminal_core::contracts::TerminalInfo;
use modus_terminal_core::registry::TerminalRegistry;
use serde_json::Value;

fn fixture() -> Value {
    let path = format!(
        "{}/tests/fixtures/terminal-summary.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn terminal_summary_matches_typescript() {
    let fixture = fixture();
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let mut registry = TerminalRegistry::default();
        let mut rendered = std::collections::HashMap::new();
        for record in case["records"].as_array().unwrap() {
            let info: TerminalInfo = serde_json::from_value(record["info"].clone()).unwrap();
            rendered.insert(
                info.id.clone(),
                record["rendered"].as_str().unwrap().to_string(),
            );
            registry.insert(info);
        }
        let session_id = case["filter"].get("sessionId").and_then(Value::as_str);
        let workspace_id = case["filter"].get("workspaceId").and_then(Value::as_str);
        let actual = registry.summarize(session_id, workspace_id, |id| {
            rendered.get(id).cloned().unwrap_or_default()
        });
        assert_eq!(actual, case["expected"].as_str().unwrap(), "{name}");
    }
}
