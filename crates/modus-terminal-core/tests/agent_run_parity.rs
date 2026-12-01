//! Parity with `apps/desktop/src/main/terminal/terminal-agent-run.ts`.

use modus_terminal_core::agent_run::{
    ReadyProbe, ReadyWhen, background_yield_ms, command_yield_ms, read_yield_ms,
};
use modus_terminal_core::contracts::TerminalInfo;
use modus_terminal_core::registry::TerminalRegistry;
use serde_json::Value;

fn fixture() -> Value {
    let path = format!(
        "{}/tests/fixtures/agent-run.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn agent_run_decisions_match_typescript() {
    let fixture = fixture();
    for row in fixture["yields"].as_array().unwrap() {
        let input = row.get("input").and_then(Value::as_i64);
        let actual = match row["kind"].as_str().unwrap() {
            "command" => command_yield_ms(input),
            "background" => background_yield_ms(input),
            "read" => read_yield_ms(input),
            other => panic!("unknown yield kind {other}"),
        };
        assert_eq!(actual, row["expected"].as_i64().unwrap());
    }

    for row in fixture["ready"].as_array().unwrap() {
        let ready: ReadyWhen = serde_json::from_value(row["input"].clone()).unwrap();
        let actual: Vec<Value> = ready
            .probes()
            .iter()
            .map(|probe| {
                let kind = match probe {
                    ReadyProbe::Log(_) => "log",
                    ReadyProbe::Port(_) => "port",
                    ReadyProbe::Http(_) => "http",
                };
                serde_json::json!({ "kind": kind, "signal": probe.signal() })
            })
            .collect();
        assert_eq!(
            serde_json::Value::Array(actual),
            row["expected"],
            "{}",
            row["name"]
        );
    }

    for row in fixture["reuse"].as_array().unwrap() {
        let mut registry = TerminalRegistry::default();
        let mut exited_ids = Vec::new();
        for record in row["records"].as_array().unwrap() {
            let info: TerminalInfo = serde_json::from_value(record["info"].clone()).unwrap();
            if record["exited"].as_bool().unwrap() {
                exited_ids.push(info.id.clone());
            }
            registry.insert(info);
        }
        for id in exited_ids {
            registry.apply_host_event(
                modus_terminal_core::host_protocol::HostEvent::Exit {
                    id,
                    exit_code: Some(0),
                },
                "2026-01-01T00:00:01.000Z",
            );
        }
        let input = &row["input"];
        let actual = registry.find_reusable_background(
            input.get("sessionId").and_then(Value::as_str),
            input["cwd"].as_str().unwrap(),
            input["command"].as_str().unwrap(),
        );
        assert_eq!(
            actual.map(|record| record.info.id.as_str()),
            row.get("expected").and_then(Value::as_str),
            "{}",
            row["name"]
        );
    }
}
