//! Parity with `apps/desktop/src/main/terminal/terminal-runtime-parity.test.ts`.
//! The composed state is not routed to production yet; this fixture locks the
//! ordering contract before a Rust terminal service takes ownership.

use modus_terminal_core::contracts::TerminalInfo;
use modus_terminal_core::host_protocol::HostEvent;
use modus_terminal_core::runtime::TerminalRuntime;
use serde_json::Value;

fn fixture() -> Value {
    let path = format!(
        "{}/tests/fixtures/terminal-runtime.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn terminal_runtime_matches_typescript_composition_fixtures() {
    for scenario in fixture()["scenarios"].as_array().unwrap() {
        let name = scenario["name"].as_str().unwrap();
        let info: TerminalInfo = serde_json::from_value(scenario["terminal"].clone()).unwrap();
        let id = info.id.clone();
        let mut runtime = TerminalRuntime::default();
        runtime.insert(info);
        let mut removal = None;
        for op in scenario["ops"].as_array().unwrap() {
            match op["type"].as_str().unwrap() {
                "data" => {
                    runtime.apply_host_event(
                        HostEvent::Data {
                            id: id.clone(),
                            data: op["data"].as_str().unwrap().to_string(),
                        },
                        "unused",
                    );
                }
                "error" => {
                    runtime.apply_host_event(
                        HostEvent::Error {
                            id: Some(id.clone()),
                            message: op["message"].as_str().unwrap().to_string(),
                        },
                        "unused",
                    );
                }
                "resize" => {
                    runtime.resize(
                        &id,
                        op["cols"].as_u64().unwrap() as u32,
                        op["rows"].as_u64().unwrap() as u32,
                    );
                }
                "exit" => {
                    runtime.apply_host_event(
                        HostEvent::Exit {
                            id: id.clone(),
                            exit_code: op.get("exitCode").and_then(Value::as_i64),
                        },
                        op["endedAt"].as_str().unwrap(),
                    );
                }
                "hostExit" => {
                    runtime.host_exited(op["endedAt"].as_str().unwrap());
                }
                "remove" => {
                    removal = runtime.remove(&id);
                }
                other => panic!("unknown op {other}"),
            }
        }

        let expected = &scenario["expected"];
        let ids: Vec<String> = runtime.list().into_iter().map(|info| info.id).collect();
        assert_eq!(
            ids,
            expected["ids"]
                .as_array()
                .unwrap()
                .iter()
                .map(|id| id.as_str().unwrap().to_string())
                .collect::<Vec<_>>(),
            "{name}: ids"
        );
        for expected_record in expected["records"].as_array().unwrap() {
            let record_id = expected_record["id"].as_str().unwrap();
            let record = runtime
                .registry()
                .get(record_id)
                .unwrap_or_else(|| panic!("{name}: missing {record_id}"));
            assert_eq!(
                runtime.render(record_id).as_deref(),
                Some(expected_record["render"].as_str().unwrap()),
                "{name}: render {record_id}"
            );
            assert_eq!(
                record.output,
                expected_record["rawOutput"].as_str().unwrap(),
                "{name}: raw output {record_id}"
            );
            assert_eq!(
                record.produced,
                expected_record["produced"].as_u64().unwrap(),
                "{name}: produced {record_id}"
            );
            assert_eq!(
                runtime.read(record_id, None, None).unwrap().output,
                expected_record["readOutput"].as_str().unwrap(),
                "{name}: read output {record_id}"
            );
            assert_eq!(
                record.exited,
                expected_record["exited"].as_bool().unwrap(),
                "{name}: exited {record_id}"
            );
            assert_eq!(
                record.info.cols,
                expected_record["cols"].as_u64().unwrap() as u32,
                "{name}: cols {record_id}"
            );
            assert_eq!(
                record.info.rows,
                expected_record["rows"].as_u64().unwrap() as u32,
                "{name}: rows {record_id}"
            );
        }
        match expected.get("removal") {
            Some(expected_removal) => {
                let removal = removal.unwrap_or_else(|| panic!("{name}: missing removal"));
                assert_eq!(
                    removal.was_running,
                    expected_removal["wasRunning"].as_bool().unwrap(),
                    "{name}: removal wasRunning"
                );
                assert_eq!(
                    removal.rendered,
                    expected_removal["rendered"].as_str().unwrap(),
                    "{name}: removal rendered"
                );
            }
            None => assert!(removal.is_none(), "{name}: unexpected removal"),
        }
    }
}
