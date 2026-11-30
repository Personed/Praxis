use modus_ui_contracts::doom_text;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    key: String,
    locale: Option<String>,
    expected: String,
}

#[test]
fn doom_text_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/doom-text.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 54);
    for case in fixture.cases {
        assert_eq!(
            doom_text(&case.key, case.locale.as_deref()),
            case.expected,
            "{}",
            case.name
        );
    }
}
