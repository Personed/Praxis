//! Pure default-model selection helpers ported from `model-service.ts`.

use serde_json::Value;

use crate::model_id::split_model_id;
use crate::ordering::{REMOVED_PROVIDER_ID, is_removed_provider};
use crate::registry::truthy;

/// `getDefaultModelId`: a non-empty configured id is preserved verbatim even
/// when unavailable; otherwise choose the first enabled non-removed provider.
pub fn default_model_id(configured: Option<&str>, models: &[Value]) -> Option<String> {
    if let Some(configured) = configured.filter(|value| !value.is_empty()) {
        return Some(configured.to_string());
    }
    models
        .iter()
        .filter(|model| {
            model.get("provider").and_then(Value::as_str) != Some(REMOVED_PROVIDER_ID)
                && truthy(model.get("enabled"))
        })
        .find_map(|model| model.get("id").and_then(Value::as_str).map(str::to_string))
}

/// `isUsableModelId`: exact enabled membership, never the removed provider.
pub fn is_usable_model_id(model_id: &str, models: &[Value]) -> bool {
    if split_model_id(Some(model_id)).is_some_and(|(provider, _)| is_removed_provider(&provider)) {
        return false;
    }
    models.iter().any(|model| {
        model.get("id").and_then(Value::as_str) == Some(model_id) && truthy(model.get("enabled"))
    })
}
