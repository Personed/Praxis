use modus_model_registry::ipc_validation::{
    parse_configure_provider_input, parse_limits_codex_enabled_input,
    parse_model_provider_id_input, parse_no_input, parse_provider_auth_operation_input,
    parse_provider_auth_response_input, parse_provider_auth_start_input,
    parse_set_provider_models_enabled_input, parse_test_custom_provider_input,
    parse_update_model_config_input, parse_upsert_custom_provider_input,
};
use serde_json::{Map, Value};

fn fixture() -> Value {
    serde_json::from_str(include_str!("fixtures/provider-ipc-validation-cases.json")).unwrap()
}

fn expand_repeat(value: &Value) -> Value {
    if let Some(object) = value.as_object() {
        if object.len() == 2 {
            if let (Some(repeat), Some(count)) = (
                object.get("$repeat").and_then(Value::as_str),
                object.get("count").and_then(Value::as_u64),
            ) {
                return Value::String(repeat.repeat(count as usize));
            }
        }
        return Value::Object(
            object
                .iter()
                .map(|(key, value)| (key.clone(), expand_repeat(value)))
                .collect::<Map<_, _>>(),
        );
    }
    if let Some(array) = value.as_array() {
        return Value::Array(array.iter().map(expand_repeat).collect());
    }
    value.clone()
}

fn assert_case(case: &Value, result: Result<Value, Vec<String>>) {
    let name = case["name"].as_str().unwrap();
    if let Some(expected) = case.get("output") {
        let actual = result.unwrap_or_else(|errors| panic!("{name}: unexpected errors {errors:?}"));
        assert_eq!(actual, *expected, "{name}");
        assert_eq!(
            serde_json::to_string(&actual).unwrap(),
            serde_json::to_string(expected).unwrap(),
            "{name} key order"
        );
    } else if let Some(errors) = case.get("errors") {
        let expected: Vec<String> = errors
            .as_array()
            .unwrap()
            .iter()
            .map(|error| error.as_str().unwrap().to_string())
            .collect();
        assert_eq!(result.unwrap_err(), expected, "{name}");
    } else {
        assert_eq!(case["ok"].as_bool().unwrap(), result.is_ok(), "{name}");
    }
}

#[test]
fn provider_ipc_validation_matches_ts_fixtures() {
    let fixture = fixture();
    let groups = [
        (
            "providerAuthStart",
            parse_provider_auth_start_input as fn(&Value) -> Result<Value, Vec<String>>,
        ),
        ("providerAuthOperation", parse_provider_auth_operation_input),
        ("providerAuthResponse", parse_provider_auth_response_input),
        ("limitsCodexEnabled", parse_limits_codex_enabled_input),
        (
            "setProviderModelsEnabled",
            parse_set_provider_models_enabled_input,
        ),
        ("configureProvider", parse_configure_provider_input),
        ("updateModelConfig", parse_update_model_config_input),
        ("upsertCustomProvider", parse_upsert_custom_provider_input),
        ("testCustomProvider", parse_test_custom_provider_input),
    ];
    for (group, parser) in groups {
        for case in fixture[group].as_array().unwrap() {
            let input = expand_repeat(&case["input"]);
            assert_case(case, parser(&input));
        }
    }
    for case in fixture["modelProviderId"].as_array().unwrap() {
        let input = expand_repeat(&case["input"]);
        assert_case(
            case,
            parse_model_provider_id_input(case.get("input").map(|_| &input)),
        );
    }
    for case in fixture["limitsNoInput"].as_array().unwrap() {
        let input = case.get("input").map(expand_repeat);
        assert_case(case, parse_no_input(input.as_ref()));
    }
}
