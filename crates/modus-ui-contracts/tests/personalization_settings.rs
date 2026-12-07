use modus_ui_contracts::{
    personalization_dirty, personalization_edit_clears_message, personalization_initial_draft,
    personalization_save_accepted, personalization_save_disabled, personalization_status_keys,
    personalization_textarea_value,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct PersonalizationFixture {
    version: u32,
    cases: Vec<PersonalizationCase>,
}

#[derive(Debug, Deserialize)]
struct PersonalizationCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

fn fixture_path() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/settings/personalization.cases.json")
}

#[test]
fn personalization_settings_contract_cases_match_fixture() {
    let raw = std::fs::read_to_string(fixture_path()).expect("fixture file must exist");
    let fixture: PersonalizationFixture = serde_json::from_str(&raw).expect("fixture must parse");
    assert_eq!(fixture.version, 1, "fixture version drifted");
    assert!(!fixture.cases.is_empty(), "fixture must not be empty");

    for case in &fixture.cases {
        match case.operation.as_str() {
            "initial-draft" => {
                let content = case.input["content"].as_str().expect("content string");
                let draft = personalization_initial_draft(content);
                assert_eq!(
                    draft,
                    case.expected["draft"].as_str().unwrap(),
                    "{}",
                    case.name
                );
                assert_eq!(
                    personalization_dirty(content, &draft),
                    case.expected["dirty"].as_bool().unwrap(),
                    "{}",
                    case.name
                );
            }
            "dirty-check" => {
                assert_eq!(
                    personalization_dirty(
                        case.input["stateContent"].as_str().unwrap(),
                        case.input["draft"].as_str().unwrap()
                    ),
                    case.expected["dirty"].as_bool().unwrap(),
                    "{}",
                    case.name
                );
            }
            "edit-clears-message" => {
                assert_eq!(personalization_edit_clears_message(), None, "{}", case.name);
                assert!(case.expected["message"].is_null(), "{}", case.name);
            }
            "save-accepted" => {
                let content = case.input["content"].as_str().unwrap();
                let (draft, message) = personalization_save_accepted(content);
                assert_eq!(
                    draft,
                    case.expected["draft"].as_str().unwrap(),
                    "{}",
                    case.name
                );
                assert_eq!(
                    message,
                    case.expected["message"].as_str().unwrap(),
                    "{}",
                    case.name
                );
            }
            "save-disabled" => {
                assert_eq!(
                    personalization_save_disabled(
                        case.input["dirty"].as_bool().unwrap(),
                        case.input["loading"].as_bool().unwrap(),
                        case.input["saving"].as_bool().unwrap()
                    ),
                    case.expected["disabled"].as_bool().unwrap(),
                    "{}",
                    case.name
                );
            }
            "textarea-value" => {
                let draft = case.input["draft"].as_str().unwrap();
                assert_eq!(
                    personalization_textarea_value(case.input["loading"].as_bool().unwrap(), draft),
                    case.expected["value"].as_str().unwrap(),
                    "{}",
                    case.name
                );
            }
            "status-keys" => {
                let (file_key, status_key) =
                    personalization_status_keys(case.input["overrideActive"].as_bool().unwrap());
                assert_eq!(
                    file_key,
                    case.expected["fileKey"].as_str().unwrap(),
                    "{}",
                    case.name
                );
                assert_eq!(
                    status_key,
                    case.expected["statusKey"].as_str().unwrap(),
                    "{}",
                    case.name
                );
            }
            other => panic!("unknown operation {other} in {}", case.name),
        }
    }
}
