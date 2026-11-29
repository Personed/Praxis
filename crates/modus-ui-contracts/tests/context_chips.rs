use modus_ui_contracts::{build_context_chips, context_chip_for, format_file_line_range};
use serde::Deserialize;
use std::path::Path;

#[derive(Deserialize)]
struct Fixture {
    version: u32,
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
fn context_chips_match_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/composer/context-chips.cases.json");
    let fixture: Fixture = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "line-range" => {
                format_file_line_range(case.input.get("range").filter(|v| !v.is_null()))
                    .map_or(serde_json::Value::Null, serde_json::Value::String)
            }
            "chip" => {
                context_chip_for(case.input.get("item").unwrap()).unwrap_or(serde_json::Value::Null)
            }
            "build" => serde_json::Value::Array(build_context_chips(
                case.input
                    .get("items")
                    .and_then(serde_json::Value::as_array)
                    .unwrap(),
            )),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
