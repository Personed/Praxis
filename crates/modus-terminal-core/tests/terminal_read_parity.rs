//! Parity with `apps/desktop/src/main/terminal/terminal-read.ts`.

use modus_terminal_core::contracts::TerminalInfo;
use modus_terminal_core::registry::{terminal_read_for, terminal_read_needs_wait};
use serde_json::Value;

fn fixture() -> Value {
    let path = format!(
        "{}/tests/fixtures/terminal-read.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn terminal_read_projection_matches_typescript() {
    let fixture = fixture();
    for row in fixture["reads"].as_array().unwrap() {
        let snapshot = &row["snapshot"];
        let info: TerminalInfo = serde_json::from_value(snapshot["info"].clone()).unwrap();
        let input = &row["input"];
        let actual = terminal_read_for(
            &info,
            snapshot["output"].as_str().unwrap(),
            snapshot["produced"].as_u64().unwrap(),
            input.get("sinceCursor").and_then(Value::as_i64),
            input
                .get("maxBytes")
                .and_then(Value::as_u64)
                .map(|value| value as usize),
        );
        assert_eq!(
            serde_json::to_value(actual).unwrap(),
            row["expected"],
            "{}",
            row["name"]
        );
    }

    for row in fixture["waits"].as_array().unwrap() {
        assert_eq!(
            terminal_read_needs_wait(
                row["exited"].as_bool().unwrap(),
                row["produced"].as_u64().unwrap(),
                row["sinceCursor"].as_i64().unwrap(),
            ),
            row["expected"].as_bool().unwrap(),
            "{}",
            row["name"]
        );
    }
}
