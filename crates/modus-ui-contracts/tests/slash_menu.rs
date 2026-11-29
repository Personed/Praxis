use modus_ui_contracts::{SlashMenuInput, build_slash_menu_items};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct SlashMenuFixture {
    version: u32,
    cases: Vec<SlashMenuCase>,
}

#[derive(Debug, Deserialize)]
struct SlashMenuCase {
    name: String,
    input: SlashMenuInput,
    expected: serde_json::Value,
}

#[test]
fn slash_menu_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/composer/slash-menu.cases.json");
    let fixture: SlashMenuFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        assert_eq!(
            serde_json::Value::Array(build_slash_menu_items(&case.input)),
            case.expected,
            "{}",
            case.name
        );
    }
}
