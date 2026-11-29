use modus_ui_contracts::{
    extract_rail_entries, message_preview, preview_left_for_rail, preview_top_for_anchor,
    rail_entry_index_at_client_y, rail_track_height,
};
use serde::Deserialize;
use std::path::Path;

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
fn f(v: &serde_json::Value, k: &str) -> f64 {
    v.get(k).and_then(serde_json::Value::as_f64).unwrap_or(0.0)
}
fn u(v: &serde_json::Value, k: &str) -> u64 {
    v.get(k).and_then(serde_json::Value::as_u64).unwrap_or(0)
}

#[test]
fn conversation_rail_matches_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/conversation-rail.cases.json");
    let fixture: Fixture = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(fixture.version, 1);
    for case in fixture.cases {
        let i = &case.input;
        let actual = match case.operation.as_str() {
            "preview" => serde_json::Value::String(message_preview(
                i.get("content")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
                u(i, "maxLength") as usize,
            )),
            "extract" => serde_json::Value::Array(extract_rail_entries(
                i.get("blocks")
                    .and_then(serde_json::Value::as_array)
                    .unwrap(),
            )),
            "track-height" => {
                serde_json::Value::String(rail_track_height(u(i, "entryCount"), u(i, "tickPitch")))
            }
            "hit-test" => rail_entry_index_at_client_y(
                f(i, "clientY"),
                f(i, "trackTop"),
                f(i, "trackHeight"),
                u(i, "entryCount"),
            )
            .map_or(serde_json::Value::Null, |v| serde_json::json!(v)),
            "preview-top" => serde_json::json!(preview_top_for_anchor(
                f(i, "anchorY"),
                f(i, "previewHeight"),
                f(i, "viewportHeight"),
                f(i, "collisionPadding")
            )),
            "preview-left" => serde_json::json!(preview_left_for_rail(
                f(i, "railRight"),
                f(i, "previewWidth"),
                f(i, "viewportWidth"),
                f(i, "sideOffset"),
                f(i, "collisionPadding")
            )),
            operation => panic!("unknown operation {operation}"),
        };
        if matches!(
            case.operation.as_str(),
            "preview-top" | "preview-left" | "hit-test"
        ) {
            assert_eq!(actual.as_f64(), case.expected.as_f64(), "{}", case.name);
        } else {
            assert_eq!(actual, case.expected, "{}", case.name);
        }
    }
}
