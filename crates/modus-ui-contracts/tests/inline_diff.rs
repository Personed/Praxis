use modus_ui_contracts::{
    compute_edit_inline_diff, compute_write_inline_diff, inline_diff_from_tool_args,
    tool_target_path,
};
use serde::Deserialize;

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
fn inline_diff_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/inline-diff.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let options = case.input.get("options").filter(|value| !value.is_null());
        let actual = match case.operation.as_str() {
            "write" => compute_write_inline_diff(
                case.input
                    .get("content")
                    .and_then(|value| value.as_str())
                    .unwrap(),
                options,
            ),
            "edit" => compute_edit_inline_diff(
                case.input
                    .get("edits")
                    .and_then(|value| value.as_array())
                    .unwrap(),
                options,
            ),
            "tool" => inline_diff_from_tool_args(
                case.input
                    .get("name")
                    .and_then(|value| value.as_str())
                    .unwrap(),
                case.input.get("args"),
                options,
            )
            .unwrap_or(serde_json::Value::Null),
            "targetPath" => tool_target_path(case.input.get("args"))
                .map(serde_json::Value::String)
                .unwrap_or(serde_json::Value::Null),
            other => panic!("unknown operation {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
