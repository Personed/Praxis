use modus_ui_contracts::project_activity_run_card;
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct RunCardFixture {
    version: u32,
    cases: Vec<RunCardCase>,
}

#[derive(Debug, Deserialize)]
struct RunCardCase {
    name: String,
    input: RunCardInput,
    expected: serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct RunCardInput {
    now: f64,
    #[serde(default)]
    blocks: Vec<serde_json::Value>,
}

#[test]
fn run_card_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/run-card.cases.json");
    let fixture: RunCardFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        let actual = project_activity_run_card(&case.input.blocks, case.input.now)
            .unwrap_or(serde_json::Value::Null);
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
