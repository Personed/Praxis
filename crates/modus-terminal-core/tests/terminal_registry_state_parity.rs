//! Parity with `apps/desktop/src/main/terminal/terminal-registry-state.ts`.

use modus_terminal_core::registry::{append_terminal_output, terminal_ids_to_prune};
use serde_json::Value;

fn fixture() -> Value {
    let path = format!(
        "{}/tests/fixtures/terminal-registry-state.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn terminal_registry_state_matches_typescript() {
    let fixture = fixture();
    for row in fixture["append"].as_array().unwrap() {
        let actual = append_terminal_output(
            row["output"]["text"].as_str().unwrap(),
            row["output"]["produced"].as_u64().unwrap(),
            row["data"].as_str().unwrap(),
            row["maxBytes"].as_u64().unwrap() as usize,
        );
        assert_eq!(
            serde_json::json!({ "text": actual.0, "produced": actual.1 }),
            row["expected"],
            "{}",
            row["name"]
        );
    }

    for row in fixture["prune"].as_array().unwrap() {
        let records: Vec<(bool, &str, Option<&str>)> = row["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|record| {
                (
                    record["exited"].as_bool().unwrap(),
                    record["id"].as_str().unwrap(),
                    record.get("endedAt").and_then(Value::as_str),
                )
            })
            .collect();
        assert_eq!(
            terminal_ids_to_prune(records, row["maxRetained"].as_u64().unwrap() as usize),
            row["expected"]
                .as_array()
                .unwrap()
                .iter()
                .map(|id| id.as_str().unwrap().to_string())
                .collect::<Vec<_>>(),
            "{}",
            row["name"]
        );
    }
}
