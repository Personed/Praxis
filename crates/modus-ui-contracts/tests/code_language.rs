use modus_ui_contracts::language_for_path;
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
fn code_language_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/code-language.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let actual = language_for_path(case.input.get("path").and_then(|v| v.as_str()));
        if let Some(expected) = case.expected.as_str() {
            assert_eq!(actual, Some(expected), "{}", case.name);
        } else {
            assert_eq!(actual, None, "{}", case.name);
        }
    }
}
