use modus_ui_contracts::{humanize_avatar_option, next_avatar_option};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    kind: String,
    input: Value,
    expected: Value,
}

#[test]
fn avatar_options_match_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/avatar-options.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.cases.len(), 19);
    for case in fixture.cases {
        let actual = match case.kind.as_str() {
            "next" => {
                let options = case.input["options"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|value| value.as_str().unwrap().to_string())
                    .collect::<Vec<_>>();
                let disabled = case.input["disabled"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(Value::as_bool)
                    .collect::<Option<Vec<_>>>()
                    .unwrap();
                next_avatar_option(
                    &options,
                    case.input["from"].as_str().unwrap(),
                    case.input["key"].as_str().unwrap(),
                    &disabled,
                )
            }
            "humanize" => Value::String(humanize_avatar_option(case.input.as_str().unwrap())),
            other => panic!("unknown case kind {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
