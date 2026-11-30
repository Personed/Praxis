use modus_ui_contracts::color_palette_hex;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    family: String,
    step: u16,
    expected: String,
}

#[test]
fn color_palette_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/color-palette.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 30);
    for case in fixture.cases {
        assert_eq!(
            color_palette_hex(&case.family, case.step),
            Some(case.expected.as_str()),
            "{} {}",
            case.family,
            case.step
        );
    }
    assert_eq!(color_palette_hex("coral", 45), None);
}
