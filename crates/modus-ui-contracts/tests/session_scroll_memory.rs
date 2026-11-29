use modus_ui_contracts::SessionScrollMemory;
use serde::Deserialize;
#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    steps: Vec<serde_json::Value>,
}
#[test]
fn session_scroll_memory_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/session-scroll-memory.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let mut memory = SessionScrollMemory::default();
        for step in case.steps {
            let id = step.get("sessionId").and_then(|v| v.as_str()).unwrap();
            match step.get("op").and_then(|v| v.as_str()).unwrap() {
                "remember" => memory.remember(
                    id,
                    step.get("scrollTop")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0),
                ),
                "read" => {
                    let actual = memory.read(id);
                    let expected = step.get("expected").unwrap();
                    if expected.is_null() {
                        assert!(actual.is_none(), "{}", case.name);
                    } else {
                        assert_eq!(actual, expected.as_f64(), "{}", case.name);
                    }
                }
                other => panic!("unknown op {other}"),
            }
        }
    }
}
