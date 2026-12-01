//! Pure model identity helpers from `model-service.ts`.

/// `modelToId`: registry lookup key in `provider/id` form.
pub fn model_to_id(provider: &str, id: &str) -> String {
    format!("{provider}/{id}")
}

/// `splitModelId`: split at the first slash while preserving later slashes in the model id.
pub fn split_model_id(model_id: Option<&str>) -> Option<(String, String)> {
    let model_id = model_id?;
    if model_id.is_empty() {
        return None;
    }
    let mut parts = model_id.split('/');
    let provider = parts.next().unwrap_or_default();
    let id_parts: Vec<&str> = parts.collect();
    if provider.is_empty() || id_parts.is_empty() {
        return None;
    }
    Some((provider.to_string(), id_parts.join("/")))
}
