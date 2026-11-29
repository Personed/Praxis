use serde_json::{Value, json};

fn rounded_even_dimension(value: f64) -> i64 {
    (value / 2.0).round() as i64 * 2
}

/// Clamp the browser host size to the widescreen Doom render budget.
pub fn doom_render_size(width: f64, height: f64) -> Value {
    let width = width.max(1.0);
    let height = height.max(1.0);
    let scale = (1600.0 / width).min(1000.0 / height).min(1.0);
    json!({
        "width": rounded_even_dimension(width * scale).max(2),
        "height": rounded_even_dimension(height * scale).max(2),
    })
}

/// Browser keyboard-event fields for one Doom internal key value.
pub fn doom_keyboard_input(value: i64) -> Value {
    if (65..=90).contains(&value) {
        let letter = char::from_u32(value as u32).unwrap();
        return json!({
            "code": format!("Key{letter}"),
            "key": letter.to_ascii_lowercase().to_string(),
            "keyCode": value,
            "which": value,
            "location": 0,
        });
    }
    if (48..=57).contains(&value) {
        let digit = char::from_u32(value as u32).unwrap();
        return json!({
            "code": format!("Digit{digit}"),
            "key": digit.to_string(),
            "keyCode": value,
            "which": value,
            "location": 0,
        });
    }
    let entry = match value {
        32 => Some(("Space".to_string(), " ".to_string(), 32, 0)),
        256 => Some(("Escape".to_string(), "Escape".to_string(), 27, 0)),
        257 => Some(("Enter".to_string(), "Enter".to_string(), 13, 0)),
        258 => Some(("Tab".to_string(), "Tab".to_string(), 9, 0)),
        259 => Some(("Backspace".to_string(), "Backspace".to_string(), 8, 0)),
        340 => Some(("ShiftLeft".to_string(), "Shift".to_string(), 16, 1)),
        344 => Some(("ShiftRight".to_string(), "Shift".to_string(), 16, 2)),
        341 => Some(("ControlLeft".to_string(), "Control".to_string(), 17, 1)),
        345 => Some(("ControlRight".to_string(), "Control".to_string(), 17, 2)),
        342 => Some(("AltLeft".to_string(), "Alt".to_string(), 18, 1)),
        346 => Some(("AltRight".to_string(), "Alt".to_string(), 18, 2)),
        290..=301 => {
            let number = value - 289;
            Some((format!("F{number}"), format!("F{number}"), value - 178, 0))
        }
        _ => None,
    };
    let Some((code, key, key_code, location)) = entry else {
        return Value::Null;
    };
    json!({
        "code": code,
        "key": key,
        "keyCode": key_code,
        "which": key_code,
        "location": location,
    })
}

/// Deterministic GZDoom startup arguments for the embedded widescreen runtime.
pub fn doom_startup_arguments(width: i64, height: i64) -> Value {
    json!([
        "-iwad",
        "/DOOM1.WAD",
        "-config",
        "/nexo.ini",
        "-skill",
        "3",
        "+vid_rendermode",
        "4",
        "+vid_preferbackend",
        "1",
        "+vid_fullscreen",
        "0",
        "+vid_defwidth",
        width.to_string(),
        "+vid_defheight",
        height.to_string(),
        "+win_w",
        width.to_string(),
        "+win_h",
        height.to_string(),
        "+vid_aspect",
        "0",
        "+vid_scalemode",
        "0",
        "+vid_vsync",
        "0",
        "+vid_maxfps",
        "60",
        "+cl_capfps",
        "0",
        "+gl_texture_filter",
        "0",
        "+uiscale",
        "0",
        "+st_scale",
        "0",
        "+screenblocks",
        "11",
        "+freelook",
        "1",
        "+m_pitch",
        "1",
        "+m_forward",
        "0",
        "+m_side",
        "0",
        "+sensitivity",
        "1.5",
        "+crosshair",
        "1",
        "+show_messages",
        "0",
        "+map",
        "e1m1",
    ])
}

/// Convert a persisted 0..100 volume percentage to the runtime gain fraction.
pub fn doom_volume_from_percent(value: &Value) -> Value {
    let Some(number) = value.as_f64() else {
        return Value::Null;
    };
    if !number.is_finite() || !(0.0..=100.0).contains(&number) {
        return Value::Null;
    }
    let fraction = number / 100.0;
    if fraction.fract() == 0.0 {
        json!(fraction as i64)
    } else {
        json!(fraction)
    }
}
