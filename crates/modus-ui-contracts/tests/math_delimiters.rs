use modus_ui_contracts::normalize_math_delimiters;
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
    input: String,
    expected: String,
}

#[test]
fn math_delimiters_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/math-delimiters.cases.json");
    let fixture: Fixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        assert_eq!(
            normalize_math_delimiters(&case.input),
            case.expected,
            "{}",
            case.name
        );
    }
}
