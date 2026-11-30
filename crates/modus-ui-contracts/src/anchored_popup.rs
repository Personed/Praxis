use serde_json::json;

/// Viewport-fixed geometry for composer popup menus anchored above the prompt field.
pub fn anchored_popup_style(
    left: f64,
    top: f64,
    width: f64,
    viewport_height: f64,
    kind: &str,
) -> serde_json::Value {
    if kind == "mention" {
        json!({
            "position": "fixed",
            "zIndex": 80,
            "left": left + 4.0,
            "bottom": viewport_height - top + 8.0,
            "width": 340,
            "maxWidth": (width - 8.0).max(180.0),
        })
    } else {
        json!({
            "position": "fixed",
            "zIndex": 80,
            "left": left + 12.0,
            "bottom": viewport_height - top + 12.0,
            "width": (width - 24.0).max(180.0),
        })
    }
}
