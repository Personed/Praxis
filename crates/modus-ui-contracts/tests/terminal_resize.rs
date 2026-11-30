use modus_ui_contracts::terminal_resize_dimensions;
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
fn terminal_resize_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/terminal-resize.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    assert_eq!(fixture.cases.len(), 6);
    for case in fixture.cases {
        let actual = terminal_resize_dimensions(
            case.input.get("cols").and_then(|v| v.as_f64()),
            case.input.get("rows").and_then(|v| v.as_f64()),
        );
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
