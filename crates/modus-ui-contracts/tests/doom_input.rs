use modus_ui_contracts::{doom_input_dos_key, doom_input_physical_code};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    kind: String,
    input: Value,
    expected: Value,
}

#[test]
fn doom_input_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/doom-input.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 41);
    for case in fixture.cases {
        let actual = match case.kind.as_str() {
            "dosKey" => doom_input_dos_key(case.input.as_str().unwrap_or("")),
            "physical" => Value::String(doom_input_physical_code(
                case.input["code"].as_str().unwrap_or(""),
                case.input["key"].as_str().unwrap_or(""),
            )),
            other => panic!("unknown case kind {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
