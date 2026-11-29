use modus_ui_contracts::{
    is_mention_href, link_mentions_in_markdown, mention_href, split_mentions,
};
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
fn markdown_mentions_match_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/markdown-mentions.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 11);
    for case in fixture.cases {
        let members = case.input["members"].as_array();
        let actual = match case.operation.as_str() {
            "split" => serde_json::Value::Array(split_mentions(
                case.input["text"].as_str().expect("text"),
                members.expect("members"),
            )),
            "link" => serde_json::Value::String(link_mentions_in_markdown(
                case.input["markdown"].as_str().expect("markdown"),
                members.expect("members"),
            )),
            "href" => serde_json::Value::String(mention_href(
                &case.input["ids"]
                    .as_array()
                    .expect("ids")
                    .iter()
                    .filter_map(serde_json::Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>(),
            )),
            _ => serde_json::Value::Bool(is_mention_href(case.input["href"].as_str())),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
