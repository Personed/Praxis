//! Fixtures shared with `apps/desktop/src/main/agent/model-registry-rust-parity.test.ts`,
//! which asserts the same expectations against the TypeScript implementation.

use modus_model_registry::model_defaults::{default_model_id, is_usable_model_id};
use modus_model_registry::model_info::model_to_info;
use modus_model_registry::thinking::{ThinkingStateInput, thinking_state_for_model};
use modus_model_registry::{
    catalog, custom_provider, model_id, native_provider, ordering, provider_limits,
};
use serde_json::{Map, Value};

fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn cases(group: &str) -> Vec<Map<String, Value>> {
    fixture("pure-helpers.json")[group]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| case.as_object().unwrap().clone())
        .collect()
}

fn map_or_null(value: Option<Map<String, Value>>) -> Value {
    value.map_or(Value::Null, Value::Object)
}

#[test]
fn custom_provider_helpers_match_ts() {
    for case in cases("sanitizeProviderId") {
        let result = custom_provider::sanitize_provider_id(case["input"].as_str().unwrap());
        match case.get("error") {
            Some(error) => assert_eq!(result.unwrap_err(), error.as_str().unwrap(), "{case:?}"),
            None => assert_eq!(result.unwrap(), case["output"].as_str().unwrap()),
        }
    }
    for case in cases("sanitizeHeaders") {
        let actual =
            custom_provider::sanitize_headers(case.get("input").and_then(Value::as_object));
        assert_eq!(map_or_null(actual), case["output"], "{case:?}");
    }
    for case in cases("applyClientHeaderOverrides") {
        let headers = case.get("headers").and_then(Value::as_object).cloned();
        let actual = custom_provider::apply_client_header_overrides(
            case.get("api").and_then(Value::as_str),
            headers,
        );
        let actual = map_or_null(actual);
        assert_eq!(actual, case["output"], "{case:?}");
        let actual_keys: Vec<_> = actual
            .as_object()
            .map(|map| map.keys().cloned().collect())
            .unwrap_or_default();
        let expected_keys: Vec<_> = case["output"]
            .as_object()
            .map(|map| map.keys().cloned().collect())
            .unwrap_or_default();
        assert_eq!(actual_keys, expected_keys, "key order {case:?}");
    }
    for case in cases("normalizeThinkingLevelMap") {
        let actual = map_or_null(custom_provider::normalize_thinking_level_map(
            case.get("input").and_then(Value::as_object),
        ));
        assert_eq!(actual, case["output"], "{case:?}");
        assert_eq!(
            serde_json::to_string(&actual).unwrap(),
            serde_json::to_string(&case["output"]).unwrap()
        );
    }
    for case in cases("normalizeModelInputKinds") {
        let actual = custom_provider::normalize_model_input_kinds(
            case.get("input")
                .and_then(Value::as_array)
                .map(Vec::as_slice),
        );
        assert_eq!(Value::from(actual), case["output"], "{case:?}");
    }
    for case in cases("normalizeCost") {
        let actual = custom_provider::normalize_cost(case.get("input").and_then(Value::as_object));
        assert_eq!(Value::Object(actual), case["output"], "{case:?}");
    }
}

#[test]
fn ordering_helpers_match_ts() {
    for case in cases("providerSortIndex") {
        assert_eq!(
            ordering::provider_sort_index(case["input"].as_str().unwrap()),
            case["output"].as_u64().unwrap()
        );
    }
    for case in cases("isModelEnabled") {
        let actual = ordering::is_model_enabled(
            case["provider"].as_str().unwrap(),
            case.get("enabled").and_then(Value::as_i64),
        );
        assert_eq!(actual, case["output"].as_bool().unwrap(), "{case:?}");
    }
}

#[test]
fn model_id_helpers_match_ts() {
    for case in cases("modelToId") {
        assert_eq!(
            model_id::model_to_id(
                case["provider"].as_str().unwrap(),
                case["id"].as_str().unwrap(),
            ),
            case["output"].as_str().unwrap(),
            "{case:?}"
        );
    }
    for case in cases("splitModelId") {
        let actual = model_id::split_model_id(case.get("input").and_then(Value::as_str));
        let actual = actual.map_or(
            Value::Null,
            |(provider, id)| serde_json::json!({ "provider": provider, "id": id }),
        );
        assert_eq!(
            serde_json::to_string(&actual).unwrap(),
            serde_json::to_string(&case["output"]).unwrap(),
            "{case:?}"
        );
    }
}

#[test]
fn thinking_state_matches_ts() {
    for case in fixture("thinking-state-cases.json")["cases"]
        .as_array()
        .unwrap()
    {
        let input = &case["input"];
        let actual = thinking_state_for_model(ThinkingStateInput {
            model: input.get("model"),
            config: input.get("config"),
            native_model: input.get("nativeModel"),
            catalog_capability: input.get("catalogCapability"),
        });
        assert_eq!(
            serde_json::to_string(&actual).unwrap(),
            serde_json::to_string(&case["output"]).unwrap(),
            "{}: {actual:?}",
            case["name"].as_str().unwrap()
        );
    }
}

#[test]
fn model_defaults_match_ts() {
    for case in fixture("model-defaults-cases.json")["defaultModelId"]
        .as_array()
        .unwrap()
    {
        let actual = default_model_id(
            case.get("configured").and_then(Value::as_str),
            case["models"].as_array().unwrap(),
        );
        assert_eq!(
            serde_json::to_string(&actual.map_or(Value::Null, Value::String)).unwrap(),
            serde_json::to_string(&case["output"]).unwrap(),
            "{}",
            case["name"].as_str().unwrap()
        );
    }
    for case in fixture("model-defaults-cases.json")["isUsableModelId"]
        .as_array()
        .unwrap()
    {
        assert_eq!(
            is_usable_model_id(
                case["modelId"].as_str().unwrap(),
                case["models"].as_array().unwrap()
            ),
            case["output"].as_bool().unwrap(),
            "{}",
            case["name"].as_str().unwrap()
        );
    }
}

#[test]
fn model_info_matches_ts() {
    for case in fixture("model-info-cases.json")["cases"]
        .as_array()
        .unwrap()
    {
        let input = &case["input"];
        let actual = model_to_info(
            &input["model"],
            input["available"].as_bool().unwrap(),
            input.get("config").filter(|value| !value.is_null()),
            input.get("providerRow").filter(|value| !value.is_null()),
            input["registryProviderName"].as_str().unwrap(),
            input.get("nativeModel").filter(|value| !value.is_null()),
            input
                .get("catalogCapability")
                .filter(|value| !value.is_null()),
        );
        assert_eq!(
            serde_json::to_string(&actual).unwrap(),
            serde_json::to_string(&case["output"]).unwrap(),
            "{}",
            case["name"].as_str().unwrap()
        );
    }
}

#[test]
fn native_provider_merge_matches_ts() {
    for case in cases("mergeNativeProviderMetadata") {
        let result =
            native_provider::merge_native_provider_metadata(&case["base"], &case["manifest"]);
        match case.get("error") {
            Some(error) => assert_eq!(result.unwrap_err(), error.as_str().unwrap(), "{case:?}"),
            None => assert_eq!(
                serde_json::to_string(&result.unwrap()).unwrap(),
                serde_json::to_string(&case["output"]).unwrap(),
                "{case:?}"
            ),
        }
    }
}

#[test]
fn provider_limit_parsers_match_ts() {
    for (group, parse) in [
        (
            "parseOpenRouter",
            provider_limits::parse_openrouter as fn(&Value) -> Option<Vec<Value>>,
        ),
        ("parseDeepSeek", provider_limits::parse_deepseek),
        (
            "parseCodexRateLimits",
            provider_limits::parse_codex_rate_limits,
        ),
    ] {
        for case in cases(group) {
            let actual = parse(&case["input"]).map_or(Value::Null, Value::from);
            assert_eq!(
                serde_json::to_string(&actual).unwrap(),
                serde_json::to_string(&case["output"]).unwrap(),
                "{group} {case:?}"
            );
        }
    }
}

#[test]
fn catalog_cases_match_ts() {
    let fixture = fixture("catalog-cases.json");
    for case in fixture["cases"].as_array().unwrap() {
        let result = catalog::parse_model_catalog(&case["document"]);
        assert_eq!(
            result.is_ok(),
            case["valid"].as_bool().unwrap(),
            "{}: {result:?}",
            case["name"]
        );
    }
    for pair in fixture["generatedAtMs"].as_array().unwrap() {
        assert_eq!(
            catalog::parse_iso_datetime_ms(pair[0].as_str().unwrap()),
            pair[1].as_i64(),
            "{pair}"
        );
    }
    for case in fixture["refreshDecisions"]["fresh"].as_array().unwrap() {
        assert_eq!(
            catalog::catalog_is_fresh_at(
                case["mtimeMs"].as_f64().unwrap(),
                case["nowMs"].as_f64().unwrap()
            ),
            case["expected"].as_bool().unwrap(),
            "{case}"
        );
    }
    for case in fixture["refreshDecisions"]["retryable"].as_array().unwrap() {
        assert_eq!(
            catalog::catalog_status_retryable(case["status"].as_u64().unwrap() as u16),
            case["expected"].as_bool().unwrap(),
            "{case}"
        );
    }
    for case in fixture["refreshDecisions"]["retryDelayMs"]
        .as_array()
        .unwrap()
    {
        assert_eq!(
            catalog::catalog_retry_delay_ms(case["attempt"].as_u64().unwrap() as u32),
            case["expected"].as_u64().unwrap(),
            "{case}"
        );
    }
}

#[test]
fn bundled_catalog_parses() {
    let path = format!("{}/../../catalog/models.json", env!("CARGO_MANIFEST_DIR"));
    let document: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let parsed = catalog::parse_model_catalog(&document).unwrap();
    assert_eq!(parsed.pi_version, document["piVersion"].as_str().unwrap());
    assert_eq!(
        parsed.providers.len(),
        document["providers"].as_object().unwrap().len()
    );
    assert!(
        parsed
            .providers
            .values()
            .all(|models| !models.as_array().unwrap().is_empty())
    );
}

#[test]
fn older_catalogs_are_not_applied() {
    let document = &fixture("catalog-cases.json")["cases"][0]["document"];
    let current = catalog::parse_model_catalog(document).unwrap();
    let mut older = document.clone();
    older["generatedAt"] = Value::from("2026-09-30T00:00:00Z");
    let older = catalog::parse_model_catalog(&older).unwrap();
    assert!(!catalog::should_apply_catalog(&current, &older));
    assert!(catalog::should_apply_catalog(&older, &current));
    assert!(catalog::should_apply_catalog(&current, &current));
}
