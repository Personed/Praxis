use regex::Regex;
use std::sync::OnceLock;

fn hex_component(value: f64) -> String {
    let clamped = value.round().clamp(0.0, 255.0) as u8;
    format!("{clamped:02x}")
}

/// Normalize CSS rgb()/rgba() tokens to Monaco's #RRGGBB[AA] color form.
pub fn css_color_to_monaco_hex(value: &str) -> Option<String> {
    if value.is_empty() {
        return None;
    }
    if value.starts_with('#') {
        return Some(value.to_string());
    }
    static RGB: OnceLock<Regex> = OnceLock::new();
    let rgb = RGB.get_or_init(|| {
        Regex::new(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)").unwrap()
    });
    let captures = rgb.captures(value)?;
    let component = |index: usize| captures.get(index)?.as_str().parse::<f64>().ok();
    let (r, g, b) = (component(1)?, component(2)?, component(3)?);
    let alpha = captures
        .get(4)
        .and_then(|value| value.as_str().parse::<f64>().ok())
        .map(|value| hex_component(value * 255.0))
        .unwrap_or_default();
    Some(format!(
        "#{}{}{}{}",
        hex_component(r),
        hex_component(g),
        hex_component(b),
        alpha
    ))
}
