use modus_ui_contracts::{
    builtin_tool_names, builtin_tool_ui_meta, group_member_tool_names, is_goal_tool_name,
    is_mcp_tool_name, mcp_tool_ui_meta, tool_names_for_profile, tool_render_kind, tool_ui_meta,
};
use serde::Deserialize;
use serde_json::Value;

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

#[test]
fn tool_catalog_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/tool-catalog.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 68);
    for case in fixture.cases {
        let input = &case.input;
        let name = input["name"].as_str().unwrap_or("");
        let actual = match case.operation.as_str() {
            "namesForProfile" => tool_names_for_profile(
                input.get("catalog").unwrap_or(&Value::Null),
                input["profile"].as_str().unwrap_or("chat"),
            ),
            "builtinUi" => builtin_tool_ui_meta(name),
            "isGoal" => Value::Bool(is_goal_tool_name(name)),
            "isMcp" => Value::Bool(is_mcp_tool_name(name)),
            "mcpUi" => mcp_tool_ui_meta(name),
            "toolUi" => tool_ui_meta(name),
            "renderKind" => Value::String(tool_render_kind(name)),
            "builtinNames" => builtin_tool_names(),
            _ => group_member_tool_names(),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
