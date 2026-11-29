use modus_ui_contracts::{class_names, width_tier};
use serde::Deserialize;
#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}
#[derive(Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}
#[test]
fn layout_primitives_match_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/layout-primitives.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "classNames" => serde_json::Value::String(class_names(
                case.input.get("values").and_then(|v| v.as_array()).unwrap(),
            )),
            "widthTier" => {
                let bp = case.input.get("breakpoints").unwrap();
                serde_json::Value::String(
                    width_tier(
                        case.input.get("width").and_then(|v| v.as_f64()).unwrap(),
                        bp.get("md").and_then(|v| v.as_f64()).unwrap(),
                        bp.get("lg").and_then(|v| v.as_f64()).unwrap(),
                    )
                    .to_string(),
                )
            }
            other => panic!("unknown operation {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
