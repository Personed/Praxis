use modus_ui_contracts::context_item_key;
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct ContextItemKeyFixture {
    version: u32,
    cases: Vec<ContextItemKeyCase>,
}

#[derive(Debug, Deserialize)]
struct ContextItemKeyCase {
    name: String,
    input: serde_json::Value,
    expected: String,
}

#[test]
fn context_item_key_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/composer/context-item-key.cases.json");
    let fixture: ContextItemKeyFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        assert_eq!(
            context_item_key(&case.input).as_deref(),
            Some(case.expected.as_str()),
            "{}",
            case.name
        );
    }
}
