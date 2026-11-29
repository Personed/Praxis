use modus_ui_contracts::{
    material_icon_file_name, material_icon_id_for_entry, material_icon_id_for_file,
};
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
fn material_icons_match_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/material-icons.cases.json"
    ))
    .expect("fixture");
    assert_eq!(fixture.cases.len(), 12);
    for case in fixture.cases {
        let input = &case.input;
        let manifest = &input["manifest"];
        let actual = match case.operation.as_str() {
            "file" => material_icon_id_for_file(input["path"].as_str().unwrap_or(""), manifest),
            "entry" => material_icon_id_for_entry(
                input["kind"].as_str().unwrap_or("file"),
                input["name"].as_str().unwrap_or(""),
                input["relativePath"].as_str().unwrap_or(""),
                input["expanded"].as_bool().unwrap_or(false),
                manifest,
            ),
            _ => material_icon_file_name(input["id"].as_str().unwrap_or(""), manifest),
        };
        assert_eq!(
            serde_json::Value::String(actual),
            case.expected,
            "{}",
            case.name
        );
    }
}
