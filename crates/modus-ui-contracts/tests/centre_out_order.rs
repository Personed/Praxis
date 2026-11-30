use modus_ui_contracts::centre_out_order;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    input: Input,
    expected: Vec<f64>,
}

#[derive(Deserialize)]
struct Input {
    count: usize,
}

#[test]
fn centre_out_order_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/centre-out-order.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        assert_eq!(
            centre_out_order(case.input.count),
            case.expected,
            "{}",
            case.name
        );
    }
}

#[test]
fn centre_out_order_is_symmetric() {
    for count in 0..12 {
        let order = centre_out_order(count);
        assert_eq!(order.len(), count);
        let reversed: Vec<f64> = order.iter().rev().copied().collect();
        assert_eq!(order, reversed, "count {count}");
    }
}
