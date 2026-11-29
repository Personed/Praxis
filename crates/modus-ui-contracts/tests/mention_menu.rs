use modus_ui_contracts::{
    MentionRowsInput, build_mention_rows, get_mention_query, is_mention_menu_open,
    move_mention_active_index, normalize_mention_active_index,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct MentionFixture {
    version: u32,
    cases: Vec<MentionCase>,
}

#[derive(Debug, Deserialize)]
struct MentionCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[test]
fn mention_menu_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/composer/mention-menu.cases.json");
    let fixture: MentionFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");
    assert_eq!(fixture.version, 1);

    for case in fixture.cases {
        match case.operation.as_str() {
            "query" => {
                let input = case.input.as_str().expect("query input");
                let actual = get_mention_query(input)
                    .map(|(start, query)| serde_json::json!({"start": start, "query": query}))
                    .unwrap_or(serde_json::Value::Null);
                assert_eq!(actual, case.expected, "{}", case.name);
            }
            "rows" => {
                let input: MentionRowsInput =
                    serde_json::from_value(case.input).expect("rows input");
                assert_eq!(
                    serde_json::Value::Array(build_mention_rows(&input)),
                    case.expected,
                    "{}",
                    case.name
                );
            }
            "open" => {
                let ready = case.input["ready"].as_bool().expect("ready");
                let view = case.input["view"].as_str().expect("view");
                let rows = case.input["rows"].as_array().expect("rows");
                assert_eq!(
                    serde_json::Value::Bool(is_mention_menu_open(ready, view, rows)),
                    case.expected,
                    "{}",
                    case.name
                );
            }
            "normalize" => {
                let rows = case.input["rows"].as_array().expect("rows");
                let index = case.input["index"].as_i64().expect("index") as isize;
                assert_eq!(
                    serde_json::Value::Number(normalize_mention_active_index(rows, index).into()),
                    case.expected,
                    "{}",
                    case.name
                );
            }
            "move" => {
                let rows = case.input["rows"].as_array().expect("rows");
                let index = case.input["index"].as_u64().expect("index") as usize;
                let delta = case.input["delta"].as_i64().expect("delta") as isize;
                assert_eq!(
                    serde_json::Value::Number(move_mention_active_index(rows, index, delta).into()),
                    case.expected,
                    "{}",
                    case.name
                );
            }
            operation => panic!("unknown operation {operation}"),
        }
    }
}
