use modus_ui_contracts::{
    doom_keyboard_input, doom_render_size, doom_startup_arguments, doom_volume_from_percent,
};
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
fn doom_protocol_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/doom-protocol.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 41);
    for case in fixture.cases {
        let actual = match case.kind.as_str() {
            "render" => doom_render_size(
                case.input["width"].as_f64().unwrap(),
                case.input["height"].as_f64().unwrap(),
            ),
            "keyboard" => doom_keyboard_input(case.input.as_i64().unwrap()),
            "startup" => doom_startup_arguments(
                case.input["width"].as_i64().unwrap(),
                case.input["height"].as_i64().unwrap(),
            ),
            "volume" => doom_volume_from_percent(&case.input),
            other => panic!("unknown case kind {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
