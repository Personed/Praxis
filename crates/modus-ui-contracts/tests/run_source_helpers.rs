use modus_ui_contracts::{
    clean_source_url, integration_name, is_external_source_tool, is_file_read_tool, run_source_key,
    source_basename, source_kind_for_url, source_urls, utf8_byte_length_limited,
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
fn run_source_helpers_match_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/run-source-helpers.cases.json"
    ))
    .expect("fixture");
    assert_eq!(fixture.cases.len(), 23);
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "utf8" => utf8_byte_length_limited(
                input["text"].as_str().unwrap_or(""),
                input["maximum"].as_u64().unwrap_or(usize::MAX as u64) as usize,
            )
            .map(|v| serde_json::json!(v))
            .unwrap_or(serde_json::Value::String(String::new())),
            "clean" => {
                serde_json::Value::String(clean_source_url(input["raw"].as_str().unwrap_or("")))
            }
            "urls" => match source_urls(input["text"].as_str().unwrap_or("")) {
                Ok(urls) => serde_json::json!(urls),
                Err(error) => serde_json::Value::String(error.to_string()),
            },
            "integration" => serde_json::Value::String(integration_name(
                input["toolName"].as_str().unwrap_or(""),
            )),
            "external" => serde_json::Value::Bool(is_external_source_tool(
                input["toolName"].as_str().unwrap_or(""),
            )),
            "filetool" => {
                serde_json::Value::Bool(is_file_read_tool(input["toolName"].as_str().unwrap_or("")))
            }
            "kind" => serde_json::Value::String(
                source_kind_for_url(input["href"].as_str().unwrap_or("")).to_string(),
            ),
            "basename" => {
                serde_json::Value::String(source_basename(input["path"].as_str().unwrap_or("")))
            }
            _ => serde_json::Value::String(run_source_key(&input["source"])),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
