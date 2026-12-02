use modus_mcp_core::ipc_validation::{
    parse_cwd_input, parse_mcp_approve_input, parse_mcp_config_files_input, parse_mcp_upsert_input,
};
use serde_json::Value;

fn fixture() -> Value {
    serde_json::from_str(include_str!("fixtures/mcp-ipc-validation-cases.json")).unwrap()
}

fn expand_repeat(value: &Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(expand_repeat).collect()),
        Value::Object(object) => {
            if object.len() == 2
                && object.contains_key("$repeatArray")
                && object.contains_key("count")
            {
                let item = expand_repeat(&object["$repeatArray"]);
                return Value::Array(
                    std::iter::repeat_n(item, object["count"].as_u64().unwrap() as usize).collect(),
                );
            }
            if object.len() == 2 && object.contains_key("$repeat") && object.contains_key("count") {
                return Value::String(
                    object["$repeat"]
                        .as_str()
                        .unwrap()
                        .repeat(object["count"].as_u64().unwrap() as usize),
                );
            }
            Value::Object(
                object
                    .iter()
                    .map(|(key, item)| (key.clone(), expand_repeat(item)))
                    .collect(),
            )
        }
        _ => value.clone(),
    }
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
        let expected = errors
            .as_array()
            .unwrap()
            .iter()
            .map(|error| error.as_str().unwrap().to_string())
            .collect::<Vec<_>>();
        assert_eq!(result.unwrap_err(), expected, "{name}");
    } else {
        assert_eq!(case["ok"].as_bool().unwrap(), result.is_ok(), "{name}");
    }
}

#[test]
fn mcp_ipc_validation_matches_ts_fixtures() {
    let fixture = fixture();
    let groups = [
        (
            "mcpApprove",
            parse_mcp_approve_input as fn(Option<&Value>) -> Result<Value, Vec<String>>,
        ),
        ("mcpConfigFiles", parse_mcp_config_files_input),
        ("mcpUpsert", parse_mcp_upsert_input),
    ];
    for (group, parser) in groups {
        for case in fixture[group].as_array().unwrap() {
            let input = expand_repeat(&case["input"]);
            assert_case(case, parser(case.get("input").map(|_| &input)));
        }
    }
    for case in fixture["cwd"].as_array().unwrap() {
        let input = case.get("input").map(expand_repeat);
        assert_case(case, parse_cwd_input(input.as_ref()));
    }
}

#[test]
fn mcp_upsert_validation_matches_existing_zod_corpus() {
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../../apps/desktop/src-tauri/src/plugins/fixtures/mcp_upsert_zod.json"
    ))
    .unwrap();
    for case in cases {
        let input = case.get("input");
        let actual = parse_mcp_upsert_input(input);
        if let Some(expected) = case.get("ok").and_then(Value::as_str) {
            let actual =
                actual.unwrap_or_else(|errors| panic!("{} errors {errors:?}", case["input"]));
            assert_eq!(
                serde_json::to_string(&actual).unwrap(),
                expected,
                "{}",
                case["input"]
            );
        } else {
            let errors = actual.unwrap_err();
            let expected = case["error"]
                .as_str()
                .unwrap()
                .strip_prefix("Invalid IPC payload for mcp:upsert: ")
                .unwrap();
            assert_eq!(errors.join(", "), expected, "{}", case["input"]);
        }
    }
}
