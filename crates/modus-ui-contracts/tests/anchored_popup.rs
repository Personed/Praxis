use modus_ui_contracts::anchored_popup_style;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Rect {
    left: f64,
    top: f64,
    width: f64,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    rect: Rect,
    #[serde(rename = "viewportHeight")]
    viewport_height: f64,
    kind: String,
    expected: serde_json::Value,
}

#[test]
fn anchored_popup_style_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/anchored-popup.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 5);
    for case in fixture.cases {
        let actual = anchored_popup_style(
            case.rect.left,
            case.rect.top,
            case.rect.width,
            case.viewport_height,
            &case.kind,
        );
        for (key, expected) in case.expected.as_object().unwrap() {
            let value = actual
                .get(key)
                .unwrap_or_else(|| panic!("missing {key}: {}", case.name));
            if let Some(expected_number) = expected.as_f64() {
                assert_eq!(
                    value.as_f64().unwrap(),
                    expected_number,
                    "{}.{key}",
                    case.name
                );
            } else {
                assert_eq!(value, expected, "{}.{key}", case.name);
            }
        }
        if case.kind == "slash" {
            assert!(actual.get("maxWidth").is_none(), "{}", case.name);
        }
    }
}
