use modus_ui_contracts::split_timeline_presentation;
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct TimelinePresentationFixture {
    version: u32,
    cases: Vec<TimelinePresentationCase>,
}

#[derive(Debug, Deserialize)]
struct TimelinePresentationCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[test]
fn timeline_presentation_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/timeline-presentation.cases.json");
    let fixture: TimelinePresentationFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        assert_eq!(case.operation, "split", "{}", case.name);
        let empty = Vec::new();
        let blocks = case
            .input
            .get("blocks")
            .and_then(serde_json::Value::as_array)
            .unwrap_or(&empty);
        let actual = split_timeline_presentation(blocks);
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
