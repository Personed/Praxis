use modus_model_registry::provider_writer::*;
use serde_json::Value;
fn fixture() -> Value {
    serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/tests/fixtures/provider-writer-cases.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap()
}
fn same(actual: Value, expected: &Value, label: &str) {
    assert_eq!(
        serde_json::to_string(&actual).unwrap(),
        serde_json::to_string(expected).unwrap(),
        "{label}"
    )
}
fn obj(v: &Value) -> &serde_json::Map<String, Value> {
    v.as_object().unwrap()
}
#[test]
fn provider_writer_matches_ts() {
    let f = fixture();
    for c in f["providerIds"].as_array().unwrap() {
        match sanitize_provider_id(c["input"].as_str().unwrap()) {
            Ok(v) => assert_eq!(v, c["output"]),
            Err(e) => assert_eq!(e, c["error"]),
        }
    }
    for c in f["baseUrlOverride"].as_array().unwrap() {
        match resolve_base_url_override(c.get("input").and_then(Value::as_str)) {
            Ok(v) => assert_eq!(v.map_or(Value::Null, Into::into), c["output"]),
            Err(e) => assert_eq!(e, c["error"]),
        }
    }
    for c in f["headers"].as_array().unwrap() {
        assert_eq!(
            sanitize_headers(c["input"].as_object()).map_or(Value::Null, Value::Object),
            c["output"]
        )
    }
    for c in f["headerOverrides"].as_array().unwrap() {
        same(
            apply_client_header_overrides(c["api"].as_str(), c["headers"].as_object())
                .map_or(Value::Null, Value::Object),
            &c["output"],
            "header overrides",
        )
    }
    for c in f["stripHeaders"].as_array().unwrap() {
        same(
            strip_client_header_overrides(c["input"].as_object())
                .map_or(Value::Null, Value::Object),
            &c["output"],
            "strip",
        )
    }
    for c in f["thinkingMaps"].as_array().unwrap() {
        same(
            normalize_thinking_level_map(c["input"].as_object()).map_or(Value::Null, Value::Object),
            &c["output"],
            "thinking map",
        )
    }
    for c in f["inputKinds"].as_array().unwrap() {
        assert_eq!(
            normalize_model_input_kinds(
                c.get("input").and_then(Value::as_array).map(Vec::as_slice)
            ),
            c["output"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        )
    }
    for c in f["costs"].as_array().unwrap() {
        same(
            Value::Object(normalize_cost(c["input"].as_object())),
            &c["output"],
            "cost",
        )
    }
    for c in f["compatibility"].as_array().unwrap() {
        same(
            model_compatibility_to_json(obj(&c["input"])).map_or(Value::Null, Value::Object),
            &c["output"],
            "compat",
        )
    }
    for c in f["apiKeys"].as_array().unwrap() {
        assert_eq!(
            custom_provider_api_key_reference(c["provider"].as_str().unwrap()),
            c["output"]
        )
    }
    for c in f["providerProtocol"].as_array().unwrap() {
        assert_eq!(provider_protocol(obj(&c["input"])), c["output"])
    }
    for c in f["normalizeCustomModel"].as_array().unwrap() {
        same(
            Value::Object(normalize_custom_model_input(obj(&c["input"])).unwrap()),
            &c["output"],
            "normalize model",
        )
    }
    for c in f["customProviderJsonConfig"].as_array().unwrap() {
        same(
            Value::Object(custom_provider_json_config(
                c["provider"].as_str().unwrap(),
                obj(&c["input"]),
                c["models"].as_array().unwrap(),
            )),
            &c["output"],
            "json config",
        )
    }
    for c in f["runtimeMutation"].as_array().unwrap() {
        same(
            custom_models_json_with_provider(
                c["content"].as_str(),
                c["provider"].as_str().unwrap(),
                c.get("config").filter(|v| !v.is_null()),
            ),
            &c["outputData"],
            "mutation",
        )
    }
    for c in f["removeRuntime"].as_array().unwrap() {
        same(
            remove_custom_models_json_data(c["content"].as_str(), c["provider"].as_str().unwrap()),
            &c["output"],
            "remove runtime",
        )
    }
    for c in f["migration"].as_array().unwrap() {
        same(
            migrate_custom_provider_runtime_config_data(c["content"].as_str()),
            &c["output"],
            "migration",
        )
    }
    for c in f["configFromJson"].as_array().unwrap() {
        same(
            custom_provider_config_from_json(
                c["provider"].as_str().unwrap(),
                c["stored"].as_object(),
            )
            .map_or(Value::Null, Value::Object),
            &c["output"],
            "config read",
        )
    }
    for c in f["providerWrite"].as_array().unwrap() {
        same(
            Value::Object(provider_config_write_values(
                obj(&c["input"]),
                c.get("existing").and_then(Value::as_object),
            )),
            &c["output"],
            "provider write",
        )
    }
    for c in f["modelWrite"].as_array().unwrap() {
        same(
            Value::Object(model_config_write_values(
                obj(&c["input"]),
                c.get("existing").and_then(Value::as_object),
            )),
            &c["output"],
            "model write",
        )
    }
    for c in f["sortIndex"].as_array().unwrap() {
        let expected = c["output"].as_u64().unwrap();
        assert_eq!(
            provider_sort_index(c["provider"].as_str().unwrap()),
            expected
        )
    }
}
