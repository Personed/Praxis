//! Pure native-provider catalog merge from `providers/native-provider-manifest.ts`.

use std::collections::HashSet;

use serde_json::{Map, Value};

fn entry_models(value: &Value) -> Option<&Vec<Value>> {
    if let Some(models) = value.as_array() {
        return Some(models);
    }
    value.get("models")?.as_array()
}

fn model_id(model: &Value) -> &str {
    model.get("id").and_then(Value::as_str).unwrap_or_default()
}

/// `mergeNativeProviderMetadata`: append native metadata after catalog models without mutating
/// either input, rejecting collisions with existing or previously merged ids.
pub fn merge_native_provider_metadata(
    base_catalog: &Value,
    manifest: &Value,
) -> Result<Value, String> {
    let base_object = base_catalog
        .as_object()
        .ok_or_else(|| "Catalog must be an object".to_string())?;
    let manifest_providers = manifest
        .get("providers")
        .and_then(Value::as_object)
        .ok_or_else(|| "Native provider manifest must contain providers".to_string())?;
    let base_providers = base_object
        .get("providers")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();

    let mut merge_order = Vec::new();
    for (provider_id, provider) in manifest_providers {
        let models = entry_models(provider)
            .ok_or_else(|| format!("Native provider entry has no models: {provider_id}"))?;
        let base_ids_in_order = base_providers
            .get(provider_id)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(model_id);
        let mut ids: HashSet<&str> = base_ids_in_order.collect();
        for model in models {
            let id = model_id(model);
            if !ids.insert(id) {
                return Err(format!(
                    "Native provider metadata collision: {provider_id}/{id}"
                ));
            }
        }
        merge_order.push((provider_id.clone(), models.clone()));
    }

    let mut providers: Map<String, Value> = base_providers;
    for (provider_id, models) in merge_order {
        let mut merged = providers
            .get(&provider_id)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        merged.extend(models);
        providers.insert(provider_id, Value::Array(merged));
    }

    let mut output = base_object.clone();
    output.insert("providers".to_string(), Value::Object(providers));
    Ok(Value::Object(output))
}
