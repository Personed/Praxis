use modus_ui_contracts::{
    format_run_duration, format_token_count, has_positive_token_usage, has_turn_footer_content,
    read_run_response_model, read_run_token_usage, resolve_run_model_label, token_usage_total,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct RunMetadataFixture {
    version: u32,
    cases: Vec<RunMetadataCase>,
}

#[derive(Debug, Deserialize)]
struct RunMetadataCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

fn optional_json(value: Option<serde_json::Value>) -> serde_json::Value {
    value.unwrap_or(serde_json::Value::Null)
}

fn nonnull_string<'a>(value: Option<&'a serde_json::Value>) -> Option<&'a str> {
    value
        .filter(|entry| !entry.is_null())
        .and_then(serde_json::Value::as_str)
}

fn nonnull_value<'a>(value: Option<&'a serde_json::Value>) -> Option<&'a serde_json::Value> {
    value.filter(|entry| !entry.is_null())
}

fn nonnull_number(value: Option<&serde_json::Value>) -> Option<f64> {
    value
        .filter(|entry| !entry.is_null())
        .and_then(serde_json::Value::as_f64)
}

#[test]
fn run_metadata_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/run-metadata.cases.json");
    let fixture: RunMetadataFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "read-usage" => optional_json(read_run_token_usage(
                case.input.get("value").unwrap_or(&serde_json::Value::Null),
            )),
            "read-model" => optional_json(read_run_response_model(
                case.input.get("value").unwrap_or(&serde_json::Value::Null),
            )),
            "token-total" => {
                token_usage_total(case.input.get("usage").unwrap_or(&serde_json::Value::Null))
                    .map_or(serde_json::Value::Null, |value| serde_json::json!(value))
            }
            "positive-usage" => serde_json::Value::Bool(has_positive_token_usage(nonnull_value(
                case.input.get("usage"),
            ))),
            "footer" => serde_json::Value::Bool(has_turn_footer_content(
                nonnull_string(case.input.get("answer")),
                nonnull_value(case.input.get("usage")),
                nonnull_string(case.input.get("modelLabel")),
            )),
            "model-label" => {
                let empty = Vec::new();
                let models = case
                    .input
                    .get("models")
                    .and_then(serde_json::Value::as_array)
                    .unwrap_or(&empty);
                resolve_run_model_label(
                    Some(models),
                    nonnull_value(case.input.get("responseModel")),
                )
                .map_or(serde_json::Value::Null, serde_json::Value::String)
            }
            "duration" => optional_json(format_run_duration(
                case.input
                    .get("startedAt")
                    .and_then(serde_json::Value::as_f64)
                    .unwrap_or(0.0),
                nonnull_number(case.input.get("userMessageCreatedAt")),
                nonnull_number(case.input.get("completedAt")),
            )),
            "token-count" => serde_json::Value::String(format_token_count(
                case.input
                    .get("value")
                    .and_then(serde_json::Value::as_f64)
                    .unwrap_or(f64::NAN),
            )),
            operation => panic!("unknown operation {operation}"),
        };
        if case.operation == "token-total" {
            assert_eq!(actual.as_f64(), case.expected.as_f64(), "{}", case.name);
        } else {
            assert_eq!(actual, case.expected, "{}", case.name);
        }
    }
}
