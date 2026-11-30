use modus_ui_contracts::{RunStage, current_run_stage, run_stage_text, tool_stage};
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
fn run_stage_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/run-stage.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 21);

    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "toolStage" => {
                let tool = case.input["toolName"].as_str().unwrap();
                serde_json::to_value(tool_stage(tool, case.input.get("args"))).unwrap()
            }
            "currentRunStage" => {
                serde_json::to_value(current_run_stage(case.input["events"].as_array().unwrap()))
                    .unwrap()
            }
            "runStageText" => {
                let stage: RunStage = serde_json::from_value(case.input).unwrap();
                serde_json::to_value(run_stage_text(&stage)).unwrap()
            }
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
