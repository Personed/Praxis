use modus_mcp_core::config::NodePathPlatform;
use modus_mcp_core::snapshot::{accept_mcp_config_files, resolve_workspace_mcp_configs};
use serde_json::{Map, Value};

fn fixture() -> Value {
    serde_json::from_str(include_str!("fixtures/mcp-config-snapshot-cases.json")).unwrap()
}

#[test]
fn mcp_config_snapshot_reducer_matches_ts() {
    let fixture = fixture();
    for case in fixture["cases"].as_array().unwrap() {
        let cwd = case["cwd"].as_str().unwrap();
        let platform = match case.get("platform").and_then(Value::as_str) {
            Some("win32") => NodePathPlatform::Win32,
            _ => NodePathPlatform::Posix,
        };
        let home = case.get("home").and_then(Value::as_str).unwrap_or("$HOME");
        let mut state = Map::new();
        for step in case["steps"].as_array().unwrap() {
            let input = step["input"].as_array().unwrap();
            let (accepted, reduced_state) =
                accept_mcp_config_files(platform, cwd, home, &state, input);
            assert_eq!(
                accepted,
                step["accepted"].as_array().unwrap().clone(),
                "{} accepted",
                case["name"]
            );
            let (servers, next_state) =
                resolve_workspace_mcp_configs(platform, cwd, home, &state, input, &Map::new());
            assert_eq!(next_state, reduced_state, "{} state", case["name"]);
            state = next_state;
            assert_eq!(
                servers,
                step["servers"].as_array().unwrap().clone(),
                "{} servers",
                case["name"]
            );
        }
    }
}
