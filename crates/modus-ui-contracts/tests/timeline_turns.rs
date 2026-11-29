use modus_ui_contracts::{
    block_render_keys, group_turn_work, group_work_items, segment_turns, visible_timeline_blocks,
};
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
fn timeline_turns_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/timeline-turns.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "render-keys" => serde_json::json!(block_render_keys(
                input.get("blocks").and_then(|v| v.as_array()).unwrap()
            )),
            "segment-turns" => serde_json::json!(segment_turns(
                input.get("blocks").and_then(|v| v.as_array()).unwrap(),
                &input
                    .get("keys")
                    .and_then(|v| v.as_array())
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap().to_string())
                    .collect::<Vec<_>>()
            )),
            "group-work-items" => serde_json::json!(group_work_items(
                input.get("items").and_then(|v| v.as_array()).unwrap()
            )),
            "group-turn-work" => serde_json::json!(group_turn_work(
                input.get("blocks").and_then(|v| v.as_array()).unwrap()
            )),
            "visible-blocks" => serde_json::json!(visible_timeline_blocks(
                input.get("blocks").and_then(|v| v.as_array()).unwrap()
            )),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
