//! Pure pending-update and terminal resize state contracts.

pub fn has_pending_downloaded_update(state: &serde_json::Value) -> bool {
    match state.get("status").and_then(|value| value.as_str()) {
        Some("ready") | Some("waiting-for-agents") | Some("installing") => true,
        Some("failed") => state
            .get("appliesOnQuit")
            .and_then(|value| value.as_bool())
            .unwrap_or(false),
        _ => false,
    }
}

fn terminal_resize_dimension(value: Option<f64>, min: f64, max: f64) -> i64 {
    match value {
        Some(value) if value.is_finite() => value.round().clamp(min, max) as i64,
        _ => min as i64,
    }
}

pub fn terminal_resize_dimensions(cols: Option<f64>, rows: Option<f64>) -> serde_json::Value {
    serde_json::json!({
        "cols": terminal_resize_dimension(cols, 20.0, 500.0),
        "rows": terminal_resize_dimension(rows, 5.0, 200.0),
    })
}
