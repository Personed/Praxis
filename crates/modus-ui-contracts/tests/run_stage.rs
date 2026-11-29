use modus_ui_contracts::current_run_stage;
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}

#[derive(Debug, Deserialize)]
struct Case {
    name: String,
    input: Input,
    expected: serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct Input {
    #[serde(default)]
    events: Vec<serde_json::Value>,
}

#[test]
fn run_stage_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/run-stage.cases.json");
    let fixture: Fixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        assert_eq!(
            current_run_stage(&case.input.events),
            case.expected,
            "{}",
            case.name
        );
    }
}
