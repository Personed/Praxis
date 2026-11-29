use modus_ui_contracts::{
    ComposerKeyboardAction, ComposerKeyboardInput, resolve_composer_keyboard_action,
};
use serde::Deserialize;
use serde_json::Value;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct KeyboardFixture {
    version: u32,
    defaults: ComposerKeyboardInput,
    cases: Vec<KeyboardCase>,
}

#[derive(Debug, Deserialize)]
struct KeyboardCase {
    name: String,
    input: Value,
    expected: ComposerKeyboardAction,
}

fn merged_input(defaults: &ComposerKeyboardInput, patch: &Value) -> ComposerKeyboardInput {
    let mut value = serde_json::to_value(defaults).expect("defaults serialize");
    let merged = value.as_object_mut().expect("input object");
    for (key, patch_value) in patch.as_object().expect("case input object") {
        merged.insert(key.clone(), patch_value.clone());
    }
    serde_json::from_value(value).expect("merged input matches contract")
}

#[test]
fn composer_keyboard_matches_shared_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/composer/keyboard.cases.json");
    let fixture: KeyboardFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("keyboard fixture exists"))
            .expect("keyboard fixture parses");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        let input = merged_input(&fixture.defaults, &case.input);
        assert_eq!(
            resolve_composer_keyboard_action(&input),
            case.expected,
            "{}",
            case.name
        );
    }
}
