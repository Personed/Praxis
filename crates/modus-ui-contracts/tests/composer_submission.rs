use modus_ui_contracts::{ComposerSubmissionInput, build_composer_submission};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct SubmissionFixture {
    version: u32,
    cases: Vec<SubmissionCase>,
}

#[derive(Debug, Deserialize)]
struct SubmissionCase {
    name: String,
    input: ComposerSubmissionInput,
    expected: serde_json::Value,
}

#[test]
fn composer_submission_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/composer/submission.cases.json");
    let fixture: SubmissionFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");
    assert_eq!(fixture.version, 1);

    for case in fixture.cases {
        assert_eq!(
            build_composer_submission(&case.input).unwrap_or(serde_json::Value::Null),
            case.expected,
            "{}",
            case.name
        );
    }
}
