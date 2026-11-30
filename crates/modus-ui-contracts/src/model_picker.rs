//! Pure model-picker visibility and grouping contracts shared with the renderer.

pub const MODUS_MODEL_PREFIX: &str = "modus/";
const MODUS_PROVIDER_ID: &str = "modus";

pub fn is_modus_model_id(id: Option<&str>) -> bool {
    id.is_some_and(|value| value.starts_with(MODUS_MODEL_PREFIX))
}

fn model_str<'a>(model: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    model.get(key).and_then(|value| value.as_str())
}

pub fn is_modus_model(model: &serde_json::Value) -> bool {
    match model_str(model, "provider") {
        Some(provider) if !provider.is_empty() => provider == MODUS_PROVIDER_ID,
        _ => is_modus_model_id(model_str(model, "id")),
    }
}

pub fn is_hidden_picker_model(model: &serde_json::Value) -> bool {
    is_modus_model(model)
}

pub fn selectable_models(models: &[serde_json::Value]) -> Vec<serde_json::Value> {
    models
        .iter()
        .filter(|model| !is_hidden_picker_model(model))
        .cloned()
        .collect()
}

fn provider_id_of(model: &serde_json::Value) -> String {
    if let Some(provider) = model_str(model, "provider") {
        if !provider.is_empty() {
            return provider.to_string();
        }
    }
    let id = model_str(model, "id").unwrap_or("");
    match id.find('/') {
        Some(slash) if slash > 0 => id[..slash].to_string(),
        _ => id.to_string(),
    }
}

pub fn build_model_picker_groups(
    models: &[serde_json::Value],
    saved_model_id: Option<&str>,
) -> serde_json::Value {
    let visible = selectable_models(models);
    let mut groups = Vec::<serde_json::Value>::new();
    for model in &visible {
        let provider_id = provider_id_of(model);
        let position = groups.iter().position(|group| {
            group.get("providerId").and_then(|v| v.as_str()) == Some(provider_id.as_str())
        });
        let index = match position {
            Some(index) => index,
            None => {
                let label = model_str(model, "providerName")
                    .filter(|value| !value.is_empty())
                    .unwrap_or(provider_id.as_str());
                groups.push(serde_json::json!({
                    "providerId": provider_id,
                    "label": label,
                    "models": []
                }));
                groups.len() - 1
            }
        };
        if let Some(group_models) = groups[index]
            .get_mut("models")
            .and_then(|v| v.as_array_mut())
        {
            group_models.push(model.clone());
        }
    }
    groups.sort_by(|a, b| {
        let a_label = a.get("label").and_then(|v| v.as_str()).unwrap_or("");
        let b_label = b.get("label").and_then(|v| v.as_str()).unwrap_or("");
        a_label.cmp(b_label).then_with(|| {
            a.get("providerId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .cmp(b.get("providerId").and_then(|v| v.as_str()).unwrap_or(""))
        })
    });

    let mut loose = Vec::new();
    if let Some(saved_id) = saved_model_id.filter(|value| !value.is_empty()) {
        if !visible
            .iter()
            .any(|model| model_str(model, "id") == Some(saved_id))
        {
            let known_name = models
                .iter()
                .find(|model| model_str(model, "id") == Some(saved_id))
                .and_then(|model| model_str(model, "name"))
                .unwrap_or(saved_id);
            loose.push(serde_json::json!({
                "id": saved_id,
                "label": format!("{known_name} (unavailable)")
            }));
        }
    }
    serde_json::json!({ "loose": loose, "groups": groups })
}
