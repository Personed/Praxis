use modus_ui_contracts::next_streaming_index;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    input: Input,
    expected: usize,
}

#[derive(Deserialize)]
struct Input {
    text: String,
    index: usize,
    elapsed: f64,
}

#[test]
fn streaming_index_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/streaming-index.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 11);
    for case in fixture.cases {
        assert_eq!(
            next_streaming_index(&case.input.text, case.input.index, case.input.elapsed),
            case.expected,
            "{}",
            case.name
        );
    }
}
