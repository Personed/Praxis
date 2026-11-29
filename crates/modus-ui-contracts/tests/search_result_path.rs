use modus_ui_contracts::resolve_search_result_target;
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct SearchPathFixture {
    version: u32,
    cases: Vec<SearchPathCase>,
}

#[derive(Debug, Deserialize)]
struct SearchPathCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[test]
fn search_result_paths_match_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/search-result-path.cases.json");
    let fixture: SearchPathFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        assert_eq!(case.operation, "resolve", "{}", case.name);
        let cwd = case.input.get("cwd").and_then(serde_json::Value::as_str);
        let search_path = case
            .input
            .get("searchPath")
            .and_then(serde_json::Value::as_str);
        let result_path = case
            .input
            .get("resultPath")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let actual = resolve_search_result_target(cwd, search_path, result_path);
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
