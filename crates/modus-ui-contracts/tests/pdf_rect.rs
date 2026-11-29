use modus_ui_contracts::{drag_box_meets_minimum, normalized_drag_box, rects_overlap};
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
fn pdf_rect_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/pdf-rect.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "overlap" => serde_json::Value::Bool(rects_overlap(
                case.input.get("a").unwrap(),
                case.input.get("b").unwrap(),
            )),
            "normalize" => normalized_drag_box(
                case.input.get("originX").and_then(|v| v.as_f64()).unwrap(),
                case.input.get("originY").and_then(|v| v.as_f64()).unwrap(),
                case.input.get("clientX").and_then(|v| v.as_f64()).unwrap(),
                case.input.get("clientY").and_then(|v| v.as_f64()).unwrap(),
            ),
            "minimum" => serde_json::Value::Bool(drag_box_meets_minimum(
                case.input.get("box").unwrap(),
                case.input.get("minimum").and_then(|v| v.as_f64()),
            )),
            other => panic!("unknown operation {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
