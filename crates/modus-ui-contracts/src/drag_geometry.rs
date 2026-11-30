//! Pure drag-selection rectangle geometry contracts.

pub fn rects_overlap(a: &serde_json::Value, b: &serde_json::Value) -> bool {
    let get = |rect: &serde_json::Value, key: &str| {
        rect.get(key)
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0)
    };
    get(a, "left") < get(b, "right")
        && get(a, "right") > get(b, "left")
        && get(a, "top") < get(b, "bottom")
        && get(a, "bottom") > get(b, "top")
}

pub(crate) fn json_f64_exact(value: f64) -> serde_json::Value {
    if value.fract() == 0.0 && value.is_finite() {
        serde_json::Value::from(value as i64)
    } else {
        serde_json::Value::from(value)
    }
}

pub fn normalized_drag_box(
    origin_x: f64,
    origin_y: f64,
    client_x: f64,
    client_y: f64,
) -> serde_json::Value {
    serde_json::json!({
        "left": json_f64_exact(origin_x.min(client_x)),
        "top": json_f64_exact(origin_y.min(client_y)),
        "right": json_f64_exact(origin_x.max(client_x)),
        "bottom": json_f64_exact(origin_y.max(client_y)),
    })
}

pub fn drag_box_meets_minimum(box_rect: &serde_json::Value, minimum: Option<f64>) -> bool {
    let minimum = minimum.unwrap_or(4.0);
    let get = |key: &str| {
        box_rect
            .get(key)
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0)
    };
    get("right") - get("left") >= minimum && get("bottom") - get("top") >= minimum
}
