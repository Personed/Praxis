use modus_ui_contracts::{active_mention_query, mention_suggestions};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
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
fn group_mentions_match_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/group-mentions.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 11);
    for case in fixture.cases {
        let actual = if case.operation == "active" {
            active_mention_query(
                case.input["text"].as_str().expect("text"),
                case.input["caret"].as_u64().expect("caret") as usize,
            )
        } else {
            serde_json::Value::Array(mention_suggestions(
                case.input["query"].as_str().expect("query"),
                case.input["members"].as_array().expect("members"),
            ))
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
