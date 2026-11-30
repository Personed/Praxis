//! Pure resize and motion recipe contracts shared with the renderer.

use crate::agent_events::json_object_merge;
use crate::drag_geometry::json_f64_exact;

pub fn trim_incomplete_trailing_tag(html: &str) -> String {
    let Some(open) = html.rfind('<') else {
        return html.to_string();
    };
    if html[open..].contains('>') {
        return html.to_string();
    }
    html[..open].to_string()
}

pub fn begin_resize_gesture(state: &mut serde_json::Value) {
    if let Some(style) = state
        .get_mut("cursorHost")
        .and_then(|host| host.get_mut("style"))
        .and_then(serde_json::Value::as_object_mut)
    {
        style.insert("cursor".to_string(), serde_json::json!("col-resize"));
        style.insert("userSelect".to_string(), serde_json::json!("none"));
    }
    if let Some(dataset) = state
        .get_mut("handle")
        .and_then(|handle| handle.get_mut("dataset"))
        .and_then(serde_json::Value::as_object_mut)
    {
        dataset.insert("resizing".to_string(), serde_json::json!(""));
    }
}

pub fn end_resize_gesture(state: &mut serde_json::Value) {
    if let Some(style) = state
        .get_mut("cursorHost")
        .and_then(|host| host.get_mut("style"))
        .and_then(serde_json::Value::as_object_mut)
    {
        style.insert("cursor".to_string(), serde_json::json!(""));
        style.insert("userSelect".to_string(), serde_json::json!(""));
    }
    if let Some(dataset) = state
        .get_mut("handle")
        .and_then(|handle| handle.get_mut("dataset"))
        .and_then(serde_json::Value::as_object_mut)
    {
        dataset.remove("resizing");
    }
}

fn motion_duration_seconds(name: &str) -> Option<f64> {
    match name {
        "instant" => Some(0.08),
        "fast" => Some(0.12),
        "base" => Some(0.16),
        "slow" => Some(0.2),
        "emphasized" => Some(0.28),
        _ => None,
    }
}

fn motion_ease_curve(name: &str) -> Option<[f64; 4]> {
    match name {
        "standard" => Some([0.22, 1.0, 0.36, 1.0]),
        "emphasized" => Some([0.16, 1.0, 0.3, 1.0]),
        "exit" => Some([0.4, 0.0, 1.0, 1.0]),
        "gentle" => Some([0.25, 0.1, 0.25, 1.0]),
        "inOut" => Some([0.42, 0.0, 0.58, 1.0]),
        "linear" => Some([0.0, 0.0, 1.0, 1.0]),
        _ => None,
    }
}

fn motion_number(value: f64) -> serde_json::Value {
    json_f64_exact(value)
}

fn motion_ease_json(name: &str) -> serde_json::Value {
    serde_json::Value::Array(
        motion_ease_curve(name)
            .unwrap_or([0.0, 0.0, 1.0, 1.0])
            .into_iter()
            .map(motion_number)
            .collect(),
    )
}

pub fn motion_layout_snap() -> serde_json::Value {
    serde_json::json!({ "duration": 0 })
}

pub fn motion_reduced_fade() -> serde_json::Value {
    serde_json::json!({
        "duration": 0.12,
        "ease": motion_ease_json("linear"),
        "layout": motion_layout_snap(),
    })
}

pub fn motion_reduced_swap_fade() -> serde_json::Value {
    serde_json::json!({
        "duration": 0.06,
        "ease": motion_ease_json("linear"),
        "layout": motion_layout_snap(),
    })
}

pub fn motion_tween(
    duration: &str,
    ease: &str,
    extra: Option<&serde_json::Value>,
) -> serde_json::Value {
    let base = serde_json::json!({
        "duration": motion_number(motion_duration_seconds(duration).unwrap_or(0.16)),
        "ease": motion_ease_json(ease),
    });
    extra.map_or(base.clone(), |extra| json_object_merge(&base, extra))
}

pub fn motion_transition(transition: &serde_json::Value, reduced: bool) -> serde_json::Value {
    if reduced {
        motion_reduced_fade()
    } else {
        transition.clone()
    }
}

pub fn motion_offset(value: f64, reduced: bool, rest: Option<f64>) -> f64 {
    if reduced { rest.unwrap_or(0.0) } else { value }
}

fn is_motion_movement_key(key: &str) -> bool {
    matches!(
        key,
        "x" | "y"
            | "z"
            | "translateX"
            | "translateY"
            | "translateZ"
            | "scale"
            | "scaleX"
            | "scaleY"
            | "rotate"
            | "rotateX"
            | "rotateY"
            | "rotateZ"
            | "skew"
            | "skewX"
            | "skewY"
            | "height"
            | "width"
            | "top"
            | "left"
            | "right"
            | "bottom"
            | "filter"
    )
}

pub fn reduced_motion_target(target: &serde_json::Value, reduced: bool) -> serde_json::Value {
    if !reduced {
        return target.clone();
    }
    let mut out = serde_json::Map::new();
    for (key, value) in target.as_object().cloned().unwrap_or_default() {
        if key == "transition" || is_motion_movement_key(&key) {
            continue;
        }
        out.insert(key, value);
    }
    serde_json::Value::Object(out)
}

fn motion_preset_json(
    initial: serde_json::Value,
    animate: serde_json::Value,
    exit: serde_json::Value,
    transition: serde_json::Value,
) -> serde_json::Value {
    serde_json::json!({
        "initial": initial,
        "animate": animate,
        "exit": exit,
        "transition": transition,
    })
}

fn reduced_motion_preset(preset: &serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "initial": reduced_motion_target(preset.get("initial").unwrap_or(&serde_json::Value::Null), true),
        "animate": reduced_motion_target(preset.get("animate").unwrap_or(&serde_json::Value::Null), true),
        "exit": reduced_motion_target(preset.get("exit").unwrap_or(&serde_json::Value::Null), true),
        "transition": motion_reduced_fade(),
    })
}

pub fn motion_preset(name: &str, reduced: bool) -> serde_json::Value {
    let preset = match name {
        "fade" => motion_preset_json(
            serde_json::json!({"opacity":0}),
            serde_json::json!({"opacity":1}),
            serde_json::json!({"opacity":0}),
            motion_tween("base", "standard", None),
        ),
        "fadeUp" => motion_preset_json(
            serde_json::json!({"opacity":0,"y":4}),
            serde_json::json!({"opacity":1,"y":0}),
            serde_json::json!({"opacity":0,"y":-3}),
            motion_tween("base", "standard", None),
        ),
        "fadeDown" => motion_preset_json(
            serde_json::json!({"opacity":0,"y":-4}),
            serde_json::json!({"opacity":1,"y":0}),
            serde_json::json!({"opacity":0,"y":-4}),
            motion_tween("base", "standard", None),
        ),
        "pop" => motion_preset_json(
            serde_json::json!({"opacity":0,"scale":0.96}),
            serde_json::json!({"opacity":1,"scale":1}),
            serde_json::json!({"opacity":0,"scale":0.96}),
            motion_tween("fast", "standard", None),
        ),
        "slideInLeft" => motion_preset_json(
            serde_json::json!({"opacity":0,"x":-24}),
            serde_json::json!({"opacity":1,"x":0}),
            serde_json::json!({"opacity":0,"x":-24}),
            motion_tween("base", "standard", None),
        ),
        _ => serde_json::Value::Null,
    };
    if reduced {
        reduced_motion_preset(&preset)
    } else {
        preset
    }
}

pub fn nav_rail_motion(reduced: bool) -> serde_json::Value {
    if reduced {
        serde_json::json!({
            "width": motion_layout_snap(),
            "content": motion_reduced_fade(),
            "offsetX": 0,
            "sheetOffsetX": 0,
            "reduced": true,
        })
    } else {
        serde_json::json!({
            "width": motion_tween("slow", "standard", None),
            "content": motion_tween("base", "standard", None),
            "offsetX": -4,
            "sheetOffsetX": -24,
            "reduced": false,
        })
    }
}

fn queued_prompt_motion_full() -> serde_json::Value {
    let layouted = motion_tween(
        "base",
        "standard",
        Some(&serde_json::json!({ "layout": motion_tween("base", "standard", None) })),
    );
    serde_json::json!({
        "strip": motion_preset_json(
            serde_json::json!({"opacity":0,"y":6}),
            serde_json::json!({"opacity":1,"y":0}),
            serde_json::json!({"opacity":0,"y":6}),
            layouted.clone(),
        ),
        "item": motion_preset_json(
            serde_json::json!({"opacity":0,"y":4}),
            serde_json::json!({"opacity":1,"y":0}),
            serde_json::json!({"opacity":0,"y":-4}),
            layouted,
        ),
    })
}

pub fn queued_prompt_motion(reduced: bool) -> serde_json::Value {
    let full = queued_prompt_motion_full();
    if !reduced {
        return full;
    }
    serde_json::json!({
        "strip": reduced_motion_preset(full.get("strip").unwrap_or(&serde_json::Value::Null)),
        "item": reduced_motion_preset(full.get("item").unwrap_or(&serde_json::Value::Null)),
    })
}

pub fn swap_motion_transition(transition: &serde_json::Value, reduced: bool) -> serde_json::Value {
    if reduced {
        motion_reduced_swap_fade()
    } else {
        transition.clone()
    }
}

pub fn image_viewer_motion(reduced: bool) -> serde_json::Value {
    let full = serde_json::json!({
        "backdrop": motion_preset_json(
            serde_json::json!({"opacity":0}),
            serde_json::json!({"opacity":1}),
            serde_json::json!({"opacity":0}),
            motion_tween("slow", "standard", None),
        ),
        "stage": motion_preset_json(
            serde_json::json!({"opacity":0,"scale":0.98}),
            serde_json::json!({"opacity":1,"scale":1}),
            serde_json::json!({"opacity":0,"scale":0.98}),
            motion_tween("slow", "emphasized", None),
        ),
        "toolbar": motion_preset_json(
            serde_json::json!({"opacity":0,"y":-4}),
            serde_json::json!({"opacity":1,"y":0}),
            serde_json::json!({"opacity":0}),
            motion_tween("base", "standard", Some(&serde_json::json!({"delay":0.04}))),
        ),
    });
    if !reduced {
        return full;
    }
    serde_json::json!({
        "backdrop": reduced_motion_preset(full.get("backdrop").unwrap_or(&serde_json::Value::Null)),
        "stage": reduced_motion_preset(full.get("stage").unwrap_or(&serde_json::Value::Null)),
        "toolbar": reduced_motion_preset(full.get("toolbar").unwrap_or(&serde_json::Value::Null)),
    })
}

pub fn composer_image_chip_motion(reduced: bool) -> serde_json::Value {
    let full = motion_preset_json(
        serde_json::json!({"opacity":0,"scale":0.92}),
        serde_json::json!({"opacity":1,"scale":1}),
        serde_json::json!({"opacity":0,"scale":0.92}),
        motion_tween("base", "standard", None),
    );
    if reduced {
        reduced_motion_preset(&full)
    } else {
        full
    }
}

pub fn panel_width_motion(full: &serde_json::Value, reduced: bool) -> serde_json::Value {
    if reduced {
        serde_json::json!({
            "width": motion_layout_snap(),
            "content": motion_reduced_fade(),
            "reduced": true,
        })
    } else {
        serde_json::json!({
            "width": full.get("width").cloned().unwrap_or(serde_json::Value::Null),
            "content": full.get("content").cloned().unwrap_or(serde_json::Value::Null),
            "reduced": false,
        })
    }
}

pub fn motion_css_var(kind: &str, name: &str) -> String {
    let mut kebab = String::new();
    for ch in name.chars() {
        if ch.is_ascii_uppercase() {
            kebab.push('-');
            kebab.push(ch.to_ascii_lowercase());
        } else {
            kebab.push(ch);
        }
    }
    format!("--motion-{kind}-{kebab}")
}

pub fn motion_css_value(kind: &str, name: &str) -> String {
    if kind == "duration" {
        let seconds = motion_duration_seconds(name).unwrap_or(0.0);
        return format!("{}ms", (seconds * 1000.0).round() as i64);
    }
    if name == "linear" {
        return "linear".to_string();
    }
    let curve = motion_ease_curve(name).unwrap_or([0.0, 0.0, 1.0, 1.0]);
    let text = curve
        .into_iter()
        .map(|value| {
            if value.fract() == 0.0 {
                format!("{}", value as i64)
            } else {
                format!("{value}")
            }
        })
        .collect::<Vec<_>>()
        .join(", ");
    format!("cubic-bezier({text})")
}

pub fn timeline_preview_motion(reduced: bool) -> serde_json::Value {
    if reduced {
        serde_json::json!({
            "initial": {"opacity":0},
            "animate": {"opacity":1},
            "exit": {"opacity":0},
            "transition": json_object_merge(
                &motion_reduced_fade(),
                &serde_json::json!({"x": motion_layout_snap(), "y": motion_layout_snap()}),
            ),
        })
    } else {
        serde_json::json!({
            "initial": {"opacity":0,"scale":0.985},
            "animate": {"opacity":1,"scale":1},
            "exit": {"opacity":0,"scale":0.99},
            "transition": motion_tween("fast", "standard", None),
        })
    }
}
