//! Parity with `apps/desktop/src/main/terminal/terminal-host-lines.ts`.

use modus_terminal_core::host_protocol::{HostEvent, HostLineReader};
use serde_json::Value;

fn fixture() -> Value {
    let path = format!(
        "{}/tests/fixtures/host-lines.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn host_line_reader_matches_typescript() {
    let fixture = fixture();
    for row in fixture["streams"].as_array().unwrap() {
        let mut reader = HostLineReader::default();
        let mut actual = Vec::new();
        for chunk in row["chunks"].as_array().unwrap() {
            actual.extend(
                reader
                    .push(chunk.as_str().unwrap())
                    .into_iter()
                    .map(Result::unwrap),
            );
        }
        let expected: Vec<HostEvent> = row["expectedEvents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|event| serde_json::from_value(event.clone()).unwrap())
            .collect();
        assert_eq!(actual, expected, "{}", row["name"]);
        assert_eq!(
            reader.buffered(),
            row["expectedBuffer"].as_str().unwrap(),
            "{}",
            row["name"]
        );
    }
}
