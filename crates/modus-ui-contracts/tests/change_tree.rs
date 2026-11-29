use modus_ui_contracts::{
    build_change_tree, change_badge, flatten_change_tree, is_change_scope, split_change_path,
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
fn change_tree_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/change-tree.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 12);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "scope" => serde_json::Value::Bool(is_change_scope(
                case.input["value"].as_str().unwrap_or_default(),
            )),
            "badge" => serde_json::Value::String(change_badge(&case.input["change"]).to_string()),
            "split" => split_change_path(case.input["path"].as_str().unwrap_or_default()),
            "tree" => serde_json::Value::Array(build_change_tree(
                case.input["changes"].as_array().expect("changes array"),
            )),
            "flatten" => {
                let collapsed = case.input["collapsed"]
                    .as_array()
                    .expect("collapsed array")
                    .iter()
                    .filter_map(|value| value.as_str().map(str::to_string))
                    .collect::<Vec<_>>();
                serde_json::Value::Array(flatten_change_tree(
                    case.input["nodes"].as_array().expect("nodes array"),
                    &collapsed,
                    0,
                ))
            }
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
