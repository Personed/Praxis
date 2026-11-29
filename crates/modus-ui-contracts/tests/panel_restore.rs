use modus_ui_contracts::{
    compute_browser_view_bounds, is_composer_draft_empty, is_navigation_untouched, plan_ui_restore,
    same_browser_bounds,
};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

fn strings(value: &serde_json::Value) -> Vec<String> {
    value
        .as_array()
        .expect("string array")
        .iter()
        .filter_map(|item| item.as_str().map(str::to_string))
        .collect()
}

#[test]
fn panel_restore_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/panel-restore.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.cases.len(), 19);
    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "bounds" => compute_browser_view_bounds(&case.input["rect"]),
            "same-bounds" => serde_json::Value::Bool(same_browser_bounds(
                &case.input["previous"],
                &case.input["next"],
            )),
            "draft-empty" => serde_json::Value::Bool(is_composer_draft_empty(&case.input["draft"])),
            "restore-plan" => plan_ui_restore(
                &case.input["state"],
                &strings(&case.input["workspaceIds"]),
                &strings(&case.input["sessionIds"]),
            ),
            "navigation-untouched" => serde_json::Value::Bool(is_navigation_untouched(
                &case.input["current"],
                case.input["defaultWorkspaceId"].as_str(),
            )),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
