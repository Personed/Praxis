use modus_ui_contracts::{file_ref_core, looks_like_file_ref};
use serde::Deserialize;
#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    input: String,
    core: String,
    looks: bool,
}
#[test]
fn file_ref_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/file-ref.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        assert_eq!(file_ref_core(&case.input), case.core, "{}", case.name);
        assert_eq!(
            looks_like_file_ref(&case.input),
            case.looks,
            "{}",
            case.name
        );
    }
}
