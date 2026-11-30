use modus_ui_contracts::{
    CollapsibleMotionPreset, ImageRect, ImageSize, NativeSurfaceSuppression,
    STREAMDOWN_MERMAID_FULLSCREEN_SELECTOR, collapsible_motion_transitions,
    image_thumb_natural_size, image_viewer_alt, image_viewer_draw_point, image_viewer_export_size,
    image_viewer_save_name, image_viewer_stage, morphing_dialog_ids, morphing_dialog_open_change,
    morphing_dialog_spring, native_surface_sync_action, resolve_morphing_dialog_open,
};
use serde_json::{Value, json};
use std::collections::HashMap;

fn assert_close(actual: &Value, expected: &Value, tolerance: f64, path: &str) {
    match (actual, expected) {
        (Value::Number(a), Value::Number(e)) => {
            let (a, e) = (a.as_f64().unwrap(), e.as_f64().unwrap());
            assert!((a - e).abs() <= tolerance, "{path}: {a} != {e}");
        }
        (Value::Array(a), Value::Array(e)) => {
            assert_eq!(a.len(), e.len(), "{path}: length");
            for (index, (a, e)) in a.iter().zip(e).enumerate() {
                assert_close(a, e, tolerance, &format!("{path}[{index}]"));
            }
        }
        (Value::Object(a), Value::Object(e)) => {
            let mut a_keys: Vec<_> = a.keys().collect();
            let mut e_keys: Vec<_> = e.keys().collect();
            a_keys.sort();
            e_keys.sort();
            assert_eq!(a_keys, e_keys, "{path}: keys");
            for (key, e) in e {
                assert_close(&a[key], e, tolerance, &format!("{path}.{key}"));
            }
        }
        _ => assert_eq!(actual, expected, "{path}"),
    }
}

fn size(value: &Value) -> ImageSize {
    serde_json::from_value(value.clone()).unwrap()
}

fn lease_states(ops: &[Value]) -> Value {
    let mut suppression = NativeSurfaceSuppression::new();
    let mut leases = HashMap::new();
    let states: Vec<Value> = ops
        .iter()
        .map(|op| {
            let (kind, name) = op.as_str().unwrap().split_once(' ').unwrap();
            if kind == "acquire" {
                leases.insert(name.to_string(), suppression.acquire());
            } else if let Some(lease) = leases.get(name) {
                suppression.release(*lease);
            }
            json!({ "count": suppression.count(), "suppressed": suppression.suppressed() })
        })
        .collect();
    Value::Array(states)
}

fn actual(kind: &str, input: &Value) -> Value {
    let num = |key: &str| input[key].as_f64().unwrap();
    match kind {
        "collapsibleMotion" => collapsible_motion_transitions(
            CollapsibleMotionPreset::parse(input["preset"].as_str().unwrap()).unwrap(),
            input["reduced"].as_bool().unwrap(),
        ),
        "imageViewerStage" => serde_json::to_value(image_viewer_stage(
            size(&input["viewport"]),
            size(&input["natural"]),
        ))
        .unwrap(),
        "imageViewerDrawPoint" => {
            let rect: ImageRect = serde_json::from_value(input["rect"].clone()).unwrap();
            serde_json::to_value(image_viewer_draw_point(
                num("clientX"),
                num("clientY"),
                rect,
            ))
            .unwrap()
        }
        "imageViewerExportSize" => {
            serde_json::to_value(image_viewer_export_size(size(input))).unwrap()
        }
        "imageThumbNaturalSize" => serde_json::to_value(image_thumb_natural_size(
            num("naturalWidth"),
            num("naturalHeight"),
            num("clientWidth"),
            num("clientHeight"),
        ))
        .unwrap(),
        "imageViewerAlt" => json!(image_viewer_alt(input["alt"].as_str())),
        "imageViewerSaveName" => json!(image_viewer_save_name(input["alt"].as_str().unwrap())),
        "morphingDialogIds" => {
            serde_json::to_value(morphing_dialog_ids(input["uniqueId"].as_str().unwrap())).unwrap()
        }
        "morphingDialogOpen" => {
            let open = input["open"].as_bool();
            json!({
                "isOpen": resolve_morphing_dialog_open(open, input["uncontrolledOpen"].as_bool().unwrap()),
                "change": morphing_dialog_open_change(open, input["next"].as_bool().unwrap()),
            })
        }
        "nativeSurfaceLeases" => lease_states(input["ops"].as_array().unwrap()),
        "nativeSurfaceSync" => json!(native_surface_sync_action(
            input["open"].as_bool().unwrap(),
            input["holding"].as_bool().unwrap(),
        )),
        other => panic!("unknown kind {other}"),
    }
}

#[test]
fn ui_primitives_match_shared_typescript_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/ui-primitives.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture["version"], 1);
    assert_eq!(
        fixture["constants"]["streamdownMermaidFullscreenSelector"],
        STREAMDOWN_MERMAID_FULLSCREEN_SELECTOR
    );
    let tolerance = fixture["floatTolerance"].as_f64().unwrap();
    let cases = fixture["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 57);
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let result = actual(case["kind"].as_str().unwrap(), &case["input"]);
        assert_close(&result, &case["expected"], tolerance, name);
    }
}

#[test]
fn draw_point_and_stage_keep_javascript_nan_semantics() {
    let point = image_viewer_draw_point(
        5.0,
        5.0,
        ImageRect {
            left: 0.0,
            top: 0.0,
            width: 0.0,
            height: 0.0,
        },
    );
    assert_eq!(point.x, 1.0);
    let nan = image_viewer_draw_point(
        0.0,
        0.0,
        ImageRect {
            left: 0.0,
            top: 0.0,
            width: 0.0,
            height: 0.0,
        },
    );
    assert!(nan.x.is_nan() && nan.y.is_nan());
}

#[test]
fn native_surface_release_is_idempotent_and_never_negative() {
    let mut suppression = NativeSurfaceSuppression::new();
    let a = suppression.acquire();
    assert!(suppression.suppressed());
    assert!(suppression.release(a));
    assert!(!suppression.release(a));
    assert_eq!(suppression.count(), 0);
    assert!(!suppression.suppressed());
}

#[test]
fn morphing_dialog_spring_matches_motion_token() {
    assert_eq!(
        morphing_dialog_spring(),
        json!({ "type": "spring", "stiffness": 280, "damping": 28, "mass": 0.8 })
    );
    let motion_ts = include_str!("../../../apps/desktop/src/renderer/src/lib/motion.ts");
    assert!(
        motion_ts.contains(r#"morph: { type: "spring", stiffness: 280, damping: 28, mass: 0.8 }"#)
    );
}
