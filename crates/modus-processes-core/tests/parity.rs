use modus_processes_core::{
    AppProcessInput, ManagedProcessInfo, TerminalProcessInput, app_to_managed,
    select_managed_process_sources, select_managed_processes, terminal_label, terminal_to_managed,
};
use serde_json::Value;

fn fixture() -> Value {
    serde_json::from_str(include_str!("fixtures/managed-process-cases.json")).unwrap()
}
fn same<T: serde::Serialize>(actual: T, expected: &Value, label: &str) {
    assert_eq!(
        serde_json::to_string(&actual).unwrap(),
        serde_json::to_string(expected).unwrap(),
        "{label}"
    );
}
fn managed(value: &Value) -> ManagedProcessInfo {
    serde_json::from_value(value.clone()).unwrap()
}
#[test]
fn managed_processes_match_ts_fixtures() {
    let fixture = fixture();
    for case in fixture["labels"].as_array().unwrap() {
        let input: TerminalProcessInput = serde_json::from_value(case["input"].clone()).unwrap();
        assert_eq!(terminal_label(&input), case["output"]);
    }
    for case in fixture["terminalMappings"].as_array().unwrap() {
        let input: TerminalProcessInput = serde_json::from_value(case["input"].clone()).unwrap();
        same(
            terminal_to_managed(&input),
            &case["output"],
            "terminal mapping",
        );
    }
    for case in fixture["appMappings"].as_array().unwrap() {
        let input: AppProcessInput = serde_json::from_value(case["input"].clone()).unwrap();
        same(app_to_managed(&input), &case["output"], "app mapping");
    }
    for case in fixture["selections"].as_array().unwrap() {
        let all = case["all"]
            .as_array()
            .unwrap()
            .iter()
            .map(managed)
            .collect::<Vec<_>>();
        let selected = select_managed_processes(&all, case["query"].as_object().unwrap());
        let ids = selected
            .iter()
            .map(|process| process.id.as_str())
            .collect::<Vec<_>>();
        let expected = case["ids"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>();
        assert_eq!(ids, expected, "{}", case["name"]);
    }
    for case in fixture["sourceSelections"].as_array().unwrap() {
        let terminals = case["terminals"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| serde_json::from_value::<TerminalProcessInput>(value.clone()).unwrap())
            .collect::<Vec<_>>();
        let apps = case["apps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| serde_json::from_value::<AppProcessInput>(value.clone()).unwrap())
            .collect::<Vec<_>>();
        let selected =
            select_managed_process_sources(&terminals, &apps, case["query"].as_object().unwrap());
        let ids = selected
            .iter()
            .map(|process| process.id.as_str())
            .collect::<Vec<_>>();
        let expected = case["ids"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>();
        assert_eq!(ids, expected, "{}", case["name"]);
    }
}

#[test]
fn platform_process_parsers_match_ts_fixtures() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/platform-process-cases.json")).unwrap();
    for case in fixture["windows"].as_array().unwrap() {
        same(
            modus_processes_core::parse_windows_process(
                case["stdout"].as_str().unwrap(),
                case["pid"].as_i64().unwrap(),
            ),
            &case["expected"],
            case["name"].as_str().unwrap(),
        );
    }
    for case in fixture["unix"].as_array().unwrap() {
        same(
            modus_processes_core::parse_unix_process(
                case["stdout"].as_str().unwrap(),
                case["pid"].as_i64().unwrap(),
            ),
            &case["expected"],
            case["name"].as_str().unwrap(),
        );
    }
}
