use modus_ui_contracts::normalize_search_text;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    input: String,
    expected: String,
}

#[test]
fn search_normalization_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/search-normalize.cases.json"
    ))
    .unwrap();
    for case in fixture.cases {
        assert_eq!(
            normalize_search_text(&case.input),
            case.expected,
            "{}",
            case.name
        );
    }
}
