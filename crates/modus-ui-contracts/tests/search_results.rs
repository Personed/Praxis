use modus_ui_contracts::{
    file_result_meta, is_search_tool_name, middle_truncate_path, parse_find_output,
    parse_grep_output, parse_web_search_output, search_query,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct SearchResultsFixture {
    version: u32,
    cases: Vec<SearchResultsCase>,
}

#[derive(Debug, Deserialize)]
struct SearchResultsCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[test]
fn search_results_match_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/search-results.cases.json");
    let fixture: SearchResultsFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "parse-grep" => parse_grep_output(
                case.input
                    .get("output")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )
            .unwrap_or(serde_json::Value::Null),
            "parse-find" => parse_find_output(
                case.input
                    .get("output")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )
            .unwrap_or(serde_json::Value::Null),
            "parse-web" => parse_web_search_output(
                case.input
                    .get("output")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )
            .unwrap_or(serde_json::Value::Null),
            "middle-truncate" => serde_json::Value::String(middle_truncate_path(
                case.input
                    .get("path")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
                case.input
                    .get("max")
                    .and_then(serde_json::Value::as_u64)
                    .unwrap_or(64) as usize,
            )),
            "file-meta" => serde_json::Value::String(file_result_meta(
                case.input.get("result").unwrap_or(&serde_json::Value::Null),
                case.input.get("locale").and_then(serde_json::Value::as_str),
            )),
            "search-query" => serde_json::Value::String(search_query(
                case.input
                    .get("name")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
                case.input.get("args"),
                case.input.get("locale").and_then(serde_json::Value::as_str),
            )),
            "is-search-tool" => serde_json::Value::Bool(is_search_tool_name(
                case.input
                    .get("name")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
