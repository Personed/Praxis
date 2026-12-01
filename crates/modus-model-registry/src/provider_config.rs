//! Pure provider-configuration input normalization from `model-service.ts`.

/// `resolveBaseUrlOverride`: `None` leaves the setting untouched, `Some("")` clears it,
/// and an http(s) URL becomes the override.
pub fn resolve_base_url_override(value: Option<&str>) -> Result<Option<String>, &'static str> {
    let Some(value) = value else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(Some(String::new()));
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Provider base URL must start with http:// or https://.");
    }
    Ok(Some(trimmed.to_string()))
}
