//! Parity with `apps/desktop/src/main/terminal/terminal-spawn.ts`.

use modus_terminal_core::host_protocol::{
    OrderedEnv, TerminalSpawnInput, spawn_host_command, terminal_info_for_spawn,
};
use serde_json::Value;

fn fixture() -> Value {
    let path = format!(
        "{}/tests/fixtures/terminal-spawn.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn terminal_spawn_projection_matches_typescript() {
    let fixture = fixture();
    for row in fixture["spawns"].as_array().unwrap() {
        let input: TerminalSpawnInput = serde_json::from_value(row["input"].clone()).unwrap();
        let info = terminal_info_for_spawn(
            row["id"].as_str().unwrap(),
            &input,
            row["startedAt"].as_str().unwrap(),
        );
        assert_eq!(
            serde_json::to_value(info).unwrap(),
            row["expectedInfo"],
            "{}",
            row["name"]
        );

        let env = OrderedEnv(
            row["agentEnv"]
                .as_array()
                .unwrap()
                .iter()
                .map(|pair| {
                    (
                        pair[0].as_str().unwrap().to_string(),
                        pair[1].as_str().unwrap().to_string(),
                    )
                })
                .collect(),
        );
        let command = spawn_host_command(
            row["id"].as_str().unwrap(),
            &input,
            row["fallbackCwd"].as_str().unwrap(),
            env,
        );
        assert_eq!(
            command.to_line(),
            row["expectedCommandLine"].as_str().unwrap(),
            "{}",
            row["name"]
        );
    }
}
