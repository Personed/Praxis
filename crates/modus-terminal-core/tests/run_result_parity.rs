//! Parity with `apps/desktop/src/main/terminal/terminal-run-result.ts`.

use modus_terminal_core::agent_run::{RunExtras, RunSnapshot, run_result};
use modus_terminal_core::contracts::TerminalInfo;
use serde_json::Value;

fn fixture() -> Value {
    let path = format!(
        "{}/tests/fixtures/run-result.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn run_result_matches_typescript() {
    let fixture = fixture();
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let snapshot = &case["snapshot"];
        let info: TerminalInfo = serde_json::from_value(snapshot["info"].clone()).unwrap();
        let rendered = snapshot["rendered"].as_str().unwrap();
        let extra = &case["extra"];
        let actual = run_result(
            RunSnapshot {
                info: &info,
                rendered,
                produced: snapshot["produced"].as_u64().unwrap(),
                background: snapshot["background"].as_bool().unwrap(),
                output_bytes: snapshot
                    .get("outputBytes")
                    .and_then(Value::as_u64)
                    .map(|v| v as usize),
                duration_ms: snapshot["durationMs"].as_u64().unwrap(),
            },
            RunExtras {
                timed_out: extra
                    .get("timedOut")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                port_in_use: extra
                    .get("portInUse")
                    .and_then(Value::as_u64)
                    .map(|v| v as u32),
                alive: extra.get("alive").and_then(Value::as_bool),
                ready: extra.get("ready").and_then(Value::as_bool),
                ready_signal: extra
                    .get("readySignal")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                reused: extra.get("reused").and_then(Value::as_bool),
            },
        );
        assert_eq!(
            serde_json::to_value(actual).unwrap(),
            case["expected"],
            "{name}"
        );
    }
}
