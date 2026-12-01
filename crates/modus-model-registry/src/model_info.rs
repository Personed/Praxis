//! Pure `modelToInfo` projection ported from `model-service.ts`.
//!
//! Registry and SQLite lookups stay in the caller: provider display fallback,
//! native-provider metadata and catalog reasoning capability are already-resolved inputs.

use serde_json::{Map, Value, json};

use crate::model_id::model_to_id;
use crate::ordering::is_model_enabled;
use crate::registry::truthy;
use crate::thinking::{ThinkingStateInput, thinking_state_for_model};

fn field<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    value
        .and_then(|value| value.get(key))
        .filter(|value| !value.is_null())
}

fn str_field<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a str> {
    field(value, key).and_then(Value::as_str)
}

/// `modelToInfo`, with `provider_display_name` already resolved to the value
/// TypeScript would obtain from `getModelRegistry().getProviderDisplayName`.
pub fn model_to_info(
    model: &Value,
    available: bool,
    config: Option<&Value>,
    provider_row: Option<&Value>,
    registry_provider_name: &str,
    native_model: Option<&Value>,
    catalog_capability: Option<&Value>,
) -> Value {
    let provider = str_field(Some(model), "provider").unwrap_or_default();
    let model_id_part = str_field(Some(model), "id").unwrap_or_default();
    let thinking = thinking_state_for_model(ThinkingStateInput {
        model: Some(model),
        config,
        native_model,
        catalog_capability,
    });
    let context_window = field(config, "context_window").or(field(Some(model), "contextWindow"));
    let max_tokens = field(config, "max_tokens").or(field(Some(model), "maxTokens"));
    let provider_name = str_field(provider_row, "display_name").unwrap_or(registry_provider_name);
    let name = str_field(config, "display_name")
        .or(str_field(Some(model), "name"))
        .unwrap_or(model_id_part);
    let source = str_field(config, "source").unwrap_or("builtin");
    let levels = thinking
        .get("levels")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let supports_thinking = truthy(field(Some(model), "reasoning"))
        || levels.iter().any(|level| level.as_str() != Some("off"));

    let mut out = Map::new();
    out.insert("id".into(), json!(model_to_id(provider, model_id_part)));
    out.insert("provider".into(), json!(provider));
    out.insert("providerName".into(), json!(provider_name));
    out.insert("name".into(), json!(name));
    out.insert("available".into(), json!(available));
    out.insert(
        "enabled".into(),
        json!(is_model_enabled(
            provider,
            field(config, "enabled").and_then(Value::as_i64),
        )),
    );
    out.insert("configured".into(), json!(config.is_some()));
    out.insert("source".into(), json!(source));
    if let Some(value) = context_window {
        out.insert("contextWindow".into(), value.clone());
    }
    if let Some(value) = max_tokens {
        out.insert("maxTokens".into(), value.clone());
    }
    out.insert("supportsThinking".into(), json!(supports_thinking));
    out.insert(
        "thinkingLevel".into(),
        thinking
            .get("selected")
            .and_then(|v| v.get("level"))
            .cloned()
            .unwrap_or(Value::Null),
    );
    out.insert("thinkingLevels".into(), Value::Array(levels));
    out.insert(
        "thinkingVariant".into(),
        thinking
            .get("selected")
            .and_then(|v| v.get("value"))
            .cloned()
            .unwrap_or(Value::Null),
    );
    out.insert(
        "thinkingOptions".into(),
        thinking
            .get("options")
            .cloned()
            .unwrap_or_else(|| json!([])),
    );
    if let Some(budget) = thinking.get("budget") {
        out.insert("thinkingBudget".into(), budget.clone());
    }
    Value::Object(out)
}
