use modus_ui_contracts::{
    is_workspace_file_href, parse_modus_file_href, to_modus_file_href, workspace_path_from_href,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct WorkspaceLinksFixture {
    version: u32,
    cases: Vec<WorkspaceLinksCase>,
}

#[derive(Debug, Deserialize)]
struct WorkspaceLinksCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

fn optional_string(value: Option<String>) -> serde_json::Value {
    value.map_or(serde_json::Value::Null, serde_json::Value::String)
}

#[test]
fn workspace_file_links_match_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/workspace-file-links.cases.json");
    let fixture: WorkspaceLinksFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "is-workspace" => serde_json::Value::Bool(is_workspace_file_href(
                case.input
                    .get("href")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )),
            "path-from-href" => optional_string(workspace_path_from_href(
                case.input
                    .get("href")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )),
            "to-modus" => serde_json::Value::String(to_modus_file_href(
                case.input
                    .get("path")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )),
            "parse-modus" => optional_string(parse_modus_file_href(
                case.input.get("href").and_then(serde_json::Value::as_str),
            )),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
