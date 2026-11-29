use modus_ui_contracts::resolve_theme_preference;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    input: Input,
    expected: String,
}

#[derive(Deserialize)]
struct Input {
    preference: String,
    #[serde(rename = "systemPrefersLight")]
    system_prefers_light: bool,
    #[serde(rename = "activeLook")]
    active_look: String,
}

#[test]
fn theme_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/theme.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 6);
    for case in fixture.cases {
        assert_eq!(
            resolve_theme_preference(
                &case.input.preference,
                case.input.system_prefers_light,
                &case.input.active_look
            ),
            case.expected,
            "{}",
            case.name
        );
    }
}
