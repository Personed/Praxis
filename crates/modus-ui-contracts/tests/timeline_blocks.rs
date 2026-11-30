use modus_ui_contracts::{
    TimelineRunSourcesSnapshot, attach_turn_actions, build_timeline_blocks,
    build_visible_timeline_blocks, latest_todos_block, pinned_todos_for_rail,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: Input,
    expected: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    #[serde(default)]
    events: Vec<Value>,
    complete_run_sources: Option<TimelineRunSourcesSnapshot>,
    #[serde(default)]
    blocks: Vec<Value>,
}

fn run(case: &Case) -> Value {
    let events = &case.input.events;
    let sources = case.input.complete_run_sources.as_ref();
    match case.operation.as_str() {
        "build-blocks" => Value::Array(build_timeline_blocks(events, sources)),
        "build-visible-blocks" => Value::Array(build_visible_timeline_blocks(events, sources)),
        "attach-turn-actions" => Value::Array(attach_turn_actions(case.input.blocks.clone())),
        "latest-todos" => latest_todos_block(events).unwrap_or(Value::Null),
        "pinned-todos" => pinned_todos_for_rail(events).unwrap_or(Value::Null),
        operation => panic!("unknown operation {operation}"),
    }
}

#[test]
fn timeline_blocks_match_shared_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/timeline-blocks.cases.json"
    ))
    .expect("timeline blocks fixture");
    assert_eq!(fixture.version, 1);
    let mut failures = Vec::new();
    for case in &fixture.cases {
        let actual = run(case);
        if actual != case.expected {
            failures.push(format!(
                "{}\n  expected: {}\n  actual:   {}",
                case.name, case.expected, actual
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}
