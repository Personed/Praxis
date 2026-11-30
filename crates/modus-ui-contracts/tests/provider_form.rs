use modus_ui_contracts::{
    ProviderFormError, create_custom_model_row, detect_thinking_preset, key_value_rows_to_record,
    model_config_to_row, parse_optional_number, parse_positive_integer, row_protocol,
    row_thinking_level_map, row_to_model_input, slugify_provider_id,
};
use serde::Deserialize;
use serde_json::{Value, json};

const ROW_ID: &str = "<row-id>";

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: Value,
    expected: Value,
}

fn row_from(overrides: &Value) -> Value {
    let mut row = create_custom_model_row(ROW_ID);
    let fields = row.as_object_mut().expect("row object");
    for (key, value) in overrides.as_object().expect("row overrides") {
        fields.insert(key.clone(), value.clone());
    }
    row
}

fn error_json(error: ProviderFormError) -> Value {
    json!({ "error": serde_json::to_value(error).expect("error json") })
}

fn js_number_json(value: f64) -> Value {
    if value.fract() == 0.0 {
        json!(value as i64)
    } else {
        json!(value)
    }
}

fn str_input<'a>(input: &'a Value, key: &str) -> &'a str {
    input[key].as_str().expect("string input")
}

#[test]
fn provider_form_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/provider-form.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 51);
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "rows" => key_value_rows_to_record(input["rows"].as_array().expect("rows")),
            "positive-int" => parse_positive_integer(input["value"].as_str())
                .map_or(Value::Null, |value| json!(value)),
            "thinking-preset" => Value::String(
                detect_thinking_preset(input.get("map").filter(|value| !value.is_null()))
                    .to_string(),
            ),
            "create-row" => create_custom_model_row(ROW_ID),
            "config-to-row" => model_config_to_row(&input["model"], &mut || ROW_ID.to_string()),
            "thinking-map" => {
                row_thinking_level_map(&row_from(&input["row"])).unwrap_or(Value::Null)
            }
            "protocol" => json!(row_protocol(
                &row_from(&input["row"]),
                str_input(input, "providerApi")
            )),
            "optional-number" => match parse_optional_number(str_input(input, "value")) {
                Ok(value) => value.map_or(Value::Null, js_number_json),
                Err(error) => error_json(error),
            },
            "model-input" => {
                match row_to_model_input(&row_from(&input["row"]), str_input(input, "providerApi"))
                {
                    Ok(value) => value,
                    Err(error) => error_json(error),
                }
            }
            "slug" => json!(slugify_provider_id(str_input(input, "name"))),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}

#[test]
fn model_config_to_row_requests_row_ids_in_renderer_order() {
    let mut next = 0;
    let row = model_config_to_row(
        &json!({ "id": "m", "name": "M", "reasoning": false, "headers": { "a": "1", "b": "2" } }),
        &mut || {
            next += 1;
            format!("id-{next}")
        },
    );
    assert_eq!(row["rowId"], "id-2");
    assert_eq!(row["headers"][0]["rowId"], "id-3");
    assert_eq!(row["headers"][1]["rowId"], "id-4");
}
