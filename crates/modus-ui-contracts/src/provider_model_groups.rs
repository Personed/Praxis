use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ProviderModelGroupText {
    pub id: String,
    pub title: String,
    pub description: String,
}

/// Group models by availability kind, preserving input order inside each group.
pub fn group_provider_models_with_text(
    models: &[Value],
    group_texts: &[ProviderModelGroupText],
) -> Vec<Value> {
    let truthy =
        |model: &Value, key: &str| model.get(key).and_then(Value::as_bool).unwrap_or(false);
    let enabled = models
        .iter()
        .filter(|model| truthy(model, "enabled"))
        .cloned()
        .collect::<Vec<_>>();
    let thinking = models
        .iter()
        .filter(|model| !truthy(model, "enabled") && truthy(model, "reasoning"))
        .cloned()
        .collect::<Vec<_>>();
    let standard = models
        .iter()
        .filter(|model| !truthy(model, "enabled") && !truthy(model, "reasoning"))
        .cloned()
        .collect::<Vec<_>>();

    group_texts
        .iter()
        .map(|group| {
            let grouped = match group.id.as_str() {
                "enabled" => enabled.clone(),
                "thinking" => thinking.clone(),
                _ => standard.clone(),
            };
            serde_json::json!({
                "id": group.id,
                "title": group.title,
                "description": group.description,
                "models": grouped,
            })
        })
        .filter(|group| {
            group
                .get("models")
                .and_then(Value::as_array)
                .is_some_and(|models| !models.is_empty())
        })
        .collect()
}
