//! Parity with `apps/desktop/src/main/terminal/agent-command-policy.ts`.

use modus_terminal_core::command_policy::{
    Platform, agent_command_env, controlled_agent_command, default_shell,
    parse_controlled_npm_check,
};
use serde_json::Value;

fn fixture() -> Value {
    let path = format!(
        "{}/tests/fixtures/command-policy.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn platform(value: &str) -> Platform {
    if value == "win32" {
        Platform::Windows
    } else {
        Platform::Other
    }
}

#[test]
fn command_policy_matches_typescript() {
    let fixture = fixture();
    for row in fixture["parseControlledNpmCheck"].as_array().unwrap() {
        let actual = parse_controlled_npm_check(row["command"].as_str().unwrap());
        match row.get("expected").filter(|expected| !expected.is_null()) {
            Some(expected) => {
                let actual = actual.unwrap_or_else(|| panic!("{}", row["name"]));
                assert_eq!(actual.script, expected["script"].as_str().unwrap());
                assert_eq!(
                    actual.workspace.as_deref(),
                    expected.get("workspace").and_then(|v| v.as_str())
                );
            }
            None => assert!(actual.is_none(), "{}", row["name"]),
        }
    }

    for row in fixture["controlledAgentCommand"].as_array().unwrap() {
        assert_eq!(
            controlled_agent_command(
                row["command"].as_str().unwrap(),
                row["cwd"].as_str().unwrap(),
                platform(row["platform"].as_str().unwrap()),
                row["processCwd"].as_str().unwrap(),
            ),
            row["expected"].as_str().unwrap(),
            "{}",
            row["name"]
        );
    }

    for row in fixture["agentCommandEnv"].as_array().unwrap() {
        let expected: Vec<(String, String)> = row["expected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                (
                    entry[0].as_str().unwrap().to_string(),
                    entry[1].as_str().unwrap().to_string(),
                )
            })
            .collect();
        assert_eq!(
            agent_command_env(platform(row["platform"].as_str().unwrap())),
            expected
        );
    }

    for row in fixture["defaultShell"].as_array().unwrap() {
        let path = row["path"].clone();
        let actual = default_shell(
            platform(row["platform"].as_str().unwrap()),
            row.get("modusDefaultShell").and_then(Value::as_str),
            row.get("shellEnv").and_then(Value::as_str),
            |exe| path.get(exe).and_then(Value::as_str).map(str::to_string),
        );
        assert_eq!(actual, row["expected"].as_str().unwrap(), "{}", row["name"]);
    }
}
