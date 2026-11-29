use modus_ui_contracts::parse_terminal_output;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[test]
fn terminal_output_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/terminal-output.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let actual = parse_terminal_output(
            case.input.get("name").and_then(|v| v.as_str()).unwrap(),
            case.input.get("args"),
            case.input.get("output").and_then(|v| v.as_str()).unwrap(),
        );
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
