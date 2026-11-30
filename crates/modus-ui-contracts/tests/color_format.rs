use modus_ui_contracts::css_color_to_monaco_hex;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    input: String,
    expected: Option<String>,
}

#[test]
fn monaco_color_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/monaco-color.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 9);
    for case in fixture.cases {
        assert_eq!(
            css_color_to_monaco_hex(&case.input).map(|value| value.to_string()),
            case.expected,
            "{}",
            case.name
        );
    }
}
