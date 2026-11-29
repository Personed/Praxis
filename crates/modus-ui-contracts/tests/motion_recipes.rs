use modus_ui_contracts::*;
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

fn string<'a>(input: &'a serde_json::Value, key: &str) -> &'a str {
    input
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
}

fn boolean(input: &serde_json::Value, key: &str) -> bool {
    input
        .get(key)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

fn null() -> &'static serde_json::Value {
    &serde_json::Value::Null
}

#[test]
fn motion_recipes_match_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/motion-recipes.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "tween" => motion_tween(
                string(input, "duration"),
                string(input, "ease"),
                input.get("extra"),
            ),
            "transition" => motion_transition(
                input.get("transition").unwrap_or(null()),
                boolean(input, "reduced"),
            ),
            "offset" => serde_json::json!(motion_offset(
                input
                    .get("value")
                    .and_then(serde_json::Value::as_f64)
                    .unwrap_or(0.0),
                boolean(input, "reduced"),
                input.get("rest").and_then(serde_json::Value::as_f64),
            )),
            "reduced-target" => reduced_motion_target(
                input.get("target").unwrap_or(null()),
                boolean(input, "reduced"),
            ),
            "preset" => motion_preset(string(input, "name"), boolean(input, "reduced")),
            "nav-rail" => nav_rail_motion(boolean(input, "reduced")),
            "queued" => queued_prompt_motion(boolean(input, "reduced")),
            "swap" => swap_motion_transition(
                input.get("transition").unwrap_or(null()),
                boolean(input, "reduced"),
            ),
            "image-viewer" => image_viewer_motion(boolean(input, "reduced")),
            "chip" => composer_image_chip_motion(boolean(input, "reduced")),
            "panel" => panel_width_motion(
                input.get("full").unwrap_or(null()),
                boolean(input, "reduced"),
            ),
            "css-var" => {
                serde_json::json!(motion_css_var(string(input, "kind"), string(input, "name")))
            }
            "css-value" => serde_json::json!(motion_css_value(
                string(input, "kind"),
                string(input, "name")
            )),
            "timeline" => timeline_preview_motion(boolean(input, "reduced")),
            other => panic!("unknown operation {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
