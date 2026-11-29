use modus_ui_contracts::{fill_catalog_text, lookup_catalog_text, resolve_group_room_locale};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[test]
fn i18n_catalog_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/i18n-catalog.cases.json"
    ))
    .expect("fixture");
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "locale" => serde_json::Value::String(
                resolve_group_room_locale(input["tag"].as_str()).to_string(),
            ),
            "lookup" => serde_json::Value::String(lookup_catalog_text(
                &input["english"],
                input.get("localized"),
                input["key"].as_str().unwrap_or(""),
            )),
            _ => serde_json::Value::String(fill_catalog_text(
                input["template"].as_str().unwrap_or(""),
                input.get("vars").filter(|v| !v.is_null()),
            )),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
