use modus_ui_contracts::{
    agent_generation_defaults, agent_roles, agent_templates, allocate_unique_group_avatar_shapes,
    capabilities_for_role, derived_role_id, describe_capabilities, effective_capabilities,
    get_agent_template, group_capability_ids, group_supported_task_kinds, has_custom_work_types,
    normalize_group_member_capabilities, role_id_for_label,
};
use serde::Deserialize;
use serde_json::{Value, json};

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

fn result_value(result: Result<Value, &'static str>) -> Value {
    match result {
        Ok(value) => json!({"value": value}),
        Err(error) => json!({"error": error}),
    }
}

fn allocate_result(result: Result<Value, String>) -> Value {
    match result {
        Ok(value) => value,
        Err(error) => json!({"error": error}),
    }
}

#[test]
fn agent_roles_match_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/agent-roles.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 52);
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "capabilityIds" => group_capability_ids(),
            "supportedTaskKinds" => group_supported_task_kinds(),
            "normalize" => result_value(normalize_group_member_capabilities(input)),
            "allocateShapes" => allocate_result(allocate_unique_group_avatar_shapes(input)),
            "roles" => agent_roles(),
            "templates" => agent_templates(),
            "template" => {
                get_agent_template(input["id"].as_str().unwrap_or("")).unwrap_or(Value::Null)
            }
            "roleCapabilities" => capabilities_for_role(input["id"].as_str().unwrap_or("")),
            "roleLabel" => Value::String(role_id_for_label(input["label"].as_str()).to_string()),
            "derivedRole" => Value::String(derived_role_id(input).to_string()),
            "effectiveCapabilities" => effective_capabilities(input),
            "customWorkTypes" => Value::Bool(has_custom_work_types(input)),
            "describeCapabilities" => Value::String(describe_capabilities(
                input.get("capabilities").unwrap_or(&Value::Null),
            )),
            _ => agent_generation_defaults(),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
