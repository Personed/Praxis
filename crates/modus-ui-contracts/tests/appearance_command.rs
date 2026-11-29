use modus_ui_contracts::{
    appearance_effective_theme, apply_appearance_input, effective_transparency, join_command_line,
    resolve_appearance, resolve_window_appearance, solid_window_background, split_command_line,
    theme_source_for, window_symbol_color,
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

#[test]
fn appearance_and_command_line_match_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/appearance-command.cases.json"
    ))
    .expect("fixture");
    assert_eq!(fixture.cases.len(), 32);
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "split" => serde_json::json!(split_command_line(input["line"].as_str().unwrap_or(""))),
            "join" => serde_json::Value::String(join_command_line(
                &input["parts"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|value| value.as_str().map(str::to_string))
                    .collect::<Vec<_>>(),
            )),
            "window" => resolve_window_appearance(
                input["platform"].as_str().unwrap_or(""),
                input["systemVersion"].as_str().unwrap_or(""),
            ),
            "theme-source" => serde_json::Value::String(
                theme_source_for(input["theme"].as_str().unwrap_or("dark")).to_string(),
            ),
            "effective-theme" => serde_json::Value::String(
                appearance_effective_theme(
                    input["theme"].as_str().unwrap_or("dark"),
                    input["osDark"].as_bool().unwrap_or(false),
                )
                .to_string(),
            ),
            "effective-transparency" => {
                serde_json::Value::String(effective_transparency(&input["preferences"]))
            }
            "apply-input" => apply_appearance_input(&input["preferences"], &input["input"]),
            "resolve" => resolve_appearance(&input["window"], &input["preferences"], &input["os"]),
            "solid-bg" => serde_json::Value::String(
                solid_window_background(input["effectiveTheme"].as_str().unwrap_or("dark"))
                    .to_string(),
            ),
            _ => serde_json::Value::String(
                window_symbol_color(input["effectiveTheme"].as_str().unwrap_or("dark")).to_string(),
            ),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
