use modus_ui_contracts::{
    find_missed_automation_occurrences, local_datetime_to_instant, next_automation_occurrence,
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

fn capture(result: Result<Value, String>) -> Value {
    match result {
        Ok(value) => serde_json::json!({ "status": "ok", "value": value }),
        Err(error) => serde_json::json!({ "status": "error", "error": error }),
    }
}

#[test]
fn automation_schedule_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/automation-schedule.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 32);
    for case in fixture.cases {
        let input = &case.input;
        let schedule = input.get("schedule").unwrap_or(&Value::Null);
        let time_zone = input["timeZone"].as_str().unwrap_or("");
        let actual = capture(match case.operation.as_str() {
            "next" => next_automation_occurrence(
                schedule,
                time_zone,
                input["after"].as_str().unwrap_or(""),
            ),
            "local" => local_datetime_to_instant(input["value"].as_str().unwrap_or(""), time_zone),
            _ => find_missed_automation_occurrences(
                schedule,
                time_zone,
                input["after"].as_str().unwrap_or(""),
                input["through"].as_str().unwrap_or(""),
            ),
        });
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
