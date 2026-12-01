use modus_terminal_core::contracts::TerminalInfo;
use modus_terminal_core::host_protocol::HostEvent;
use modus_terminal_core::registry::TerminalRegistry;
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
struct Fixture {
    scenarios: Vec<Scenario>,
}

#[derive(Debug, Deserialize)]
struct Scenario {
    name: String,
    infos: Vec<TerminalInfo>,
    operations: Vec<Value>,
    #[serde(rename = "expectedIds")]
    expected_ids: Vec<String>,
    #[serde(rename = "expectedInfos")]
    expected_infos: Vec<TerminalInfo>,
}

#[test]
fn terminal_actions_match_typescript() {
    let fixture: Fixture =
        serde_json::from_str(include_str!("fixtures/terminal-actions.json")).unwrap();
    for scenario in fixture.scenarios {
        let mut registry = TerminalRegistry::default();
        for info in &scenario.infos {
            registry.insert(info.clone());
        }
        for operation in &scenario.operations {
            match operation["op"].as_str().unwrap() {
                "acceptsInput" => assert_eq!(
                    registry.accepts_input(operation["id"].as_str().unwrap()),
                    operation["expected"].as_bool().unwrap(),
                    "{}: acceptsInput",
                    scenario.name
                ),
                "resize" => assert_eq!(
                    registry.resize(
                        operation["id"].as_str().unwrap(),
                        operation["cols"].as_u64().unwrap() as u32,
                        operation["rows"].as_u64().unwrap() as u32,
                    ),
                    operation["expected"].as_bool().unwrap(),
                    "{}: resize",
                    scenario.name
                ),
                "shouldKill" => assert_eq!(
                    registry.should_kill(operation["id"].as_str().unwrap()),
                    operation["expected"].as_bool().unwrap(),
                    "{}: shouldKill",
                    scenario.name
                ),
                "list" => assert_eq!(
                    serde_json::to_value(registry.list()).unwrap(),
                    operation["expectedInfos"],
                    "{}: list",
                    scenario.name
                ),
                "remove" => {
                    let actual = registry.remove(operation["id"].as_str().unwrap());
                    assert_eq!(
                        actual.is_some(),
                        operation["expected"]["found"].as_bool().unwrap(),
                        "{}: remove found",
                        scenario.name
                    );
                    if let Some(expected_running) = operation["expected"].get("wasRunning") {
                        assert_eq!(
                            actual,
                            Some(expected_running.as_bool().unwrap()),
                            "{}: remove running",
                            scenario.name
                        );
                    }
                }
                "applyExit" => {
                    registry.apply_host_event(
                        HostEvent::Exit {
                            id: operation["id"].as_str().unwrap().to_string(),
                            exit_code: operation["exitCode"].as_i64(),
                        },
                        operation["endedAt"].as_str().unwrap(),
                    );
                }
                op => panic!("unknown operation {op}"),
            }
        }
        let ids: Vec<String> = registry.list().into_iter().map(|info| info.id).collect();
        assert_eq!(ids, scenario.expected_ids, "{}: ids", scenario.name);
        assert_eq!(
            registry.list(),
            scenario.expected_infos,
            "{}: infos",
            scenario.name
        );
    }
}
