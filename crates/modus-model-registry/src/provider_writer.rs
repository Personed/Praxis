//! IO-free writer/config transformations for custom model providers.
//!
//! Inputs are current JSON text/data plus an explicit mutation; outputs are deterministic. The
//! real filesystem writers, SQLite statements, live registry, OAuth/probe flows and IPC remain in
//! TypeScript until the owning domain is migrated.

use serde_json::{Map, Value, json};

use crate::custom_provider;
use crate::custom_provider::{
    DEFAULT_CONTEXT_WINDOW, DEFAULT_CUSTOM_API, DEFAULT_MAX_TOKENS, MANAGED_CLIENT_HEADER_KEYS,
};
use crate::ordering;
use crate::registry::truthy;

fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{000B}' | '\u{000C}' | '\r' | ' ' | '\u{00A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

fn trim(value: &str) -> &str {
    value.trim_matches(is_js_space)
}

fn is_nullish(value: Option<&Value>) -> bool {
    value.is_none_or(Value::is_null)
}

fn nullish_or(value: Option<&Value>, fallback: Value) -> Value {
    if is_nullish(value) {
        fallback
    } else {
        value.cloned().unwrap()
    }
}

fn merge_objects(
    base: Option<&Map<String, Value>>,
    overlay: Option<&Map<String, Value>>,
) -> Option<Map<String, Value>> {
    let mut merged = base.cloned().unwrap_or_default();
    if let Some(overlay) = overlay {
        for (key, value) in overlay {
            merged.insert(key.clone(), value.clone());
        }
    }
    (!merged.is_empty()).then_some(merged)
}

/// `sanitizeProviderId`.
pub fn sanitize_provider_id(value: &str) -> Result<String, String> {
    custom_provider::sanitize_provider_id(value)
}

/// `resolveBaseUrlOverride`.
pub fn resolve_base_url_override(value: Option<&str>) -> Result<Option<String>, String> {
    let Some(value) = value else { return Ok(None) };
    let trimmed = trim(value);
    if trimmed.is_empty() {
        return Ok(Some(String::new()));
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Ok(Some(trimmed.to_owned()))
    } else {
        Err("Provider base URL must start with http:// or https://.".to_owned())
    }
}

/// `sanitizeHeaders`.
pub fn sanitize_headers(headers: Option<&Map<String, Value>>) -> Option<Map<String, Value>> {
    custom_provider::sanitize_headers(headers)
}

/// `clientHeaderOverridesFor`.
pub fn client_header_overrides_for(api: Option<&str>) -> Option<Map<String, Value>> {
    custom_provider::client_header_overrides_for(api)
}

/// `applyClientHeaderOverrides`.
pub fn apply_client_header_overrides(
    api: Option<&str>,
    headers: Option<&Map<String, Value>>,
) -> Option<Map<String, Value>> {
    custom_provider::apply_client_header_overrides(api, headers.cloned())
}

/// `stripClientHeaderOverrides`.
pub fn strip_client_header_overrides(
    headers: Option<&Map<String, Value>>,
) -> Option<Map<String, Value>> {
    let mut result = Map::new();
    for (key, value) in headers? {
        if !MANAGED_CLIENT_HEADER_KEYS.contains(&key.as_str()) {
            result.insert(key.clone(), value.clone());
        }
    }
    (!result.is_empty()).then_some(result)
}

/// `normalizeThinkingLevelMap`.
pub fn normalize_thinking_level_map(
    input: Option<&Map<String, Value>>,
) -> Option<Map<String, Value>> {
    custom_provider::normalize_thinking_level_map(input)
}

/// `normalizeModelInputKinds`.
pub fn normalize_model_input_kinds(input: Option<&[Value]>) -> Vec<String> {
    custom_provider::normalize_model_input_kinds(input)
}

/// `normalizeCost`.
pub fn normalize_cost(cost: Option<&Map<String, Value>>) -> Map<String, Value> {
    custom_provider::normalize_cost(cost)
}

/// `providerCompatibilityToJson`.
pub fn provider_compatibility_to_json(input: &Map<String, Value>) -> Option<Map<String, Value>> {
    merge_objects(
        input.get("compat").and_then(Value::as_object),
        input.get("compatibility").and_then(Value::as_object),
    )
}

/// `modelCompatibilityToJson`.
pub fn model_compatibility_to_json(input: &Map<String, Value>) -> Option<Map<String, Value>> {
    let compatibility = input.get("compatibility").and_then(Value::as_object);
    let mut structured = Map::new();
    if let Some(format) = compatibility.and_then(|value| value.get("thinkingFormat"))
        && truthy(Some(format))
        && format.as_str() != Some("none")
    {
        structured.insert("thinkingFormat".to_owned(), format.clone());
    }
    if let Some(value) = compatibility.and_then(|value| value.get("supportsUsageInStreaming")) {
        structured.insert("supportsUsageInStreaming".to_owned(), value.clone());
    }
    if truthy(compatibility.and_then(|value| value.get("forceAdaptiveThinking"))) {
        structured.insert("forceAdaptiveThinking".to_owned(), true.into());
    }
    if truthy(compatibility.and_then(|value| value.get("allowEmptySignature"))) {
        structured.insert("allowEmptySignature".to_owned(), true.into());
    }
    merge_objects(
        input.get("compat").and_then(Value::as_object),
        Some(&structured),
    )
}

/// `normalizeCustomModelInput`, including object-spread retention of unknown/input fields.
pub fn normalize_custom_model_input(
    input: &Map<String, Value>,
) -> Result<Map<String, Value>, String> {
    let id = trim(input.get("id").and_then(Value::as_str).unwrap_or("")).to_owned();
    if id.is_empty() {
        return Err("Model id is required.".to_owned());
    }
    let mut output = input.clone();
    let name = input
        .get("name")
        .and_then(Value::as_str)
        .map(trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(&id)
        .to_owned();
    output.insert("id".to_owned(), id.into());
    output.insert("name".to_owned(), name.into());

    if let Some(api) = input
        .get("api")
        .and_then(Value::as_str)
        .map(trim)
        .filter(|value| !value.is_empty())
    {
        output.insert("api".to_owned(), api.into());
    }
    if let Some(base_url) = input
        .get("baseUrl")
        .and_then(Value::as_str)
        .map(trim)
        .filter(|value| !value.is_empty())
    {
        output.insert("baseUrl".to_owned(), base_url.into());
    }
    if let Some(headers) = sanitize_headers(input.get("headers").and_then(Value::as_object)) {
        output.insert("headers".to_owned(), headers.into());
    }
    if let Some(map) =
        normalize_thinking_level_map(input.get("thinkingLevelMap").and_then(Value::as_object))
    {
        output.insert("thinkingLevelMap".to_owned(), map.into());
    }

    output.insert(
        "contextWindow".to_owned(),
        nullish_or(
            input.get("contextWindow"),
            crate::js_number(DEFAULT_CONTEXT_WINDOW),
        ),
    );
    output.insert(
        "maxTokens".to_owned(),
        nullish_or(input.get("maxTokens"), crate::js_number(DEFAULT_MAX_TOKENS)),
    );
    output.insert(
        "input".to_owned(),
        normalize_model_input_kinds(
            input
                .get("input")
                .and_then(Value::as_array)
                .map(Vec::as_slice),
        )
        .into(),
    );
    output.insert(
        "cost".to_owned(),
        normalize_cost(input.get("cost").and_then(Value::as_object)).into(),
    );
    Ok(output)
}

/// `customProviderApiKeyReference`.
pub fn custom_provider_api_key_reference(provider: &str) -> String {
    let upper: String = provider
        .chars()
        .flat_map(char::to_uppercase)
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    format!("$MODUS_{upper}_API_KEY")
}

/// `providerProtocol`: provider-level api, else the first truthy model-level api, else default.
pub fn provider_protocol(provider: &Map<String, Value>) -> String {
    if let Some(api) = provider.get("api").and_then(Value::as_str) {
        return api.to_owned();
    }
    provider
        .get("models")
        .and_then(Value::as_array)
        .and_then(|models| {
            models.iter().find_map(|model| {
                model
                    .get("api")
                    .filter(|api| truthy(Some(api)))
                    .and_then(Value::as_str)
            })
        })
        .unwrap_or(DEFAULT_CUSTOM_API)
        .to_owned()
}

/// The deterministic `CustomProviderJson` written by `upsertCustomProvider` for normalized models.
pub fn custom_provider_json_config(
    provider: &str,
    input: &Map<String, Value>,
    models: &[Value],
) -> Map<String, Value> {
    let api = input
        .get("api")
        .and_then(Value::as_str)
        .map(trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_CUSTOM_API);
    let headers = sanitize_headers(input.get("headers").and_then(Value::as_object));
    let provider_compat = provider_compatibility_to_json(input);
    let runtime_headers = apply_client_header_overrides(Some(api), headers.as_ref());

    let mut output = Map::new();
    output.insert(
        "name".to_owned(),
        trim(input.get("name").and_then(Value::as_str).unwrap_or("")).into(),
    );
    output.insert(
        "baseUrl".to_owned(),
        trim(input.get("baseUrl").and_then(Value::as_str).unwrap_or("")).into(),
    );
    output.insert("api".to_owned(), api.into());
    output.insert(
        "apiKey".to_owned(),
        custom_provider_api_key_reference(provider).into(),
    );

    let mut json_models = Vec::new();
    for model in models {
        let mut item = Map::new();
        item.insert(
            "id".to_owned(),
            model.get("id").cloned().unwrap_or(Value::Null),
        );
        item.insert(
            "name".to_owned(),
            nullish_or(
                model.get("name"),
                model.get("id").cloned().unwrap_or(Value::Null),
            ),
        );
        for key in ["api", "baseUrl"] {
            if let Some(value) = model.get(key).filter(|value| truthy(Some(value))) {
                item.insert(key.to_owned(), value.clone());
            }
        }
        if let Some(headers) = model
            .get("headers")
            .and_then(Value::as_object)
            .filter(|headers| !headers.is_empty())
        {
            item.insert("headers".to_owned(), headers.clone().into());
        }
        item.insert(
            "reasoning".to_owned(),
            nullish_or(model.get("reasoning"), false.into()),
        );
        item.insert(
            "input".to_owned(),
            normalize_model_input_kinds(
                model
                    .get("input")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice),
            )
            .into(),
        );
        item.insert(
            "contextWindow".to_owned(),
            nullish_or(
                model.get("contextWindow"),
                crate::js_number(DEFAULT_CONTEXT_WINDOW),
            ),
        );
        item.insert(
            "maxTokens".to_owned(),
            nullish_or(model.get("maxTokens"), crate::js_number(DEFAULT_MAX_TOKENS)),
        );
        item.insert(
            "cost".to_owned(),
            normalize_cost(model.get("cost").and_then(Value::as_object)).into(),
        );
        if let Some(compat) = model
            .as_object()
            .and_then(model_compatibility_to_json)
            .filter(|compat| truthy(Some(&Value::Object(compat.clone()))))
        {
            item.insert("compat".to_owned(), compat.into());
        }
        if let Some(map) = model
            .get("thinkingLevelMap")
            .filter(|value| truthy(Some(value)))
        {
            item.insert("thinkingLevelMap".to_owned(), map.clone());
        }
        json_models.push(Value::Object(item));
    }
    output.insert("models".to_owned(), json_models.into());
    if let Some(value) = input.get("authHeader") {
        output.insert("authHeader".to_owned(), value.clone());
    }
    if let Some(headers) = runtime_headers {
        output.insert("headers".to_owned(), headers.into());
    }
    if let Some(compat) = provider_compat {
        output.insert("compat".to_owned(), compat.into());
    }
    output
}

/// `parseCustomModelsJsonText`.
pub fn parse_custom_models_json_text(content: Option<&str>) -> Value {
    content
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_else(|| json!({"providers":{}}))
}

/// `serializeCustomModelsJson`.
pub fn serialize_custom_models_json(data: &Value) -> String {
    format!("{}\n", serde_json::to_string_pretty(data).unwrap())
}

/// `customModelsJsonWithProvider`.
pub fn custom_models_json_with_provider(
    content: Option<&str>,
    provider: &str,
    config: Option<&Value>,
) -> Value {
    let mut data = parse_custom_models_json_text(content);
    if data.is_object() && is_nullish(data.get("providers")) {
        data["providers"] = json!({});
    }
    if let Some(config) = config.filter(|config| truthy(Some(config))) {
        data["providers"][provider] = config.clone();
    } else if let Some(providers) = data.get_mut("providers").and_then(Value::as_object_mut) {
        providers.shift_remove(provider);
    }
    data
}

/// `removeCustomModelsJsonData`: provider removal plus the no-op/write decision.
pub fn remove_custom_models_json_data(content: Option<&str>, provider: &str) -> Value {
    let mut data = parse_custom_models_json_text(content);
    let exists = data
        .get("providers")
        .and_then(Value::as_object)
        .is_some_and(|providers| providers.contains_key(provider));
    if !exists {
        return json!({"data":data,"changed":false});
    }
    if let Some(providers) = data.get_mut("providers").and_then(Value::as_object_mut) {
        providers.shift_remove(provider);
    }
    json!({"data":data,"changed":true})
}

/// `migrateCustomProviderRuntimeConfigData`.
pub fn migrate_custom_provider_runtime_config_data(content: Option<&str>) -> Value {
    let mut data = parse_custom_models_json_text(content);
    if !truthy(data.get("providers")) {
        return json!({"data":data,"changed":false});
    }
    let mut changed = false;
    if let Some(providers) = data.get_mut("providers").and_then(Value::as_object_mut) {
        for provider in providers.values_mut().filter_map(Value::as_object_mut) {
            let protocol = provider_protocol(provider);
            let headers = apply_client_header_overrides(
                Some(&protocol),
                sanitize_headers(provider.get("headers").and_then(Value::as_object)).as_ref(),
            );
            let previous = provider
                .get("headers")
                .map(|value| serde_json::to_string(value).unwrap());
            let next = headers
                .as_ref()
                .map(|value| serde_json::to_string(&Value::Object(value.clone())).unwrap());
            if let (Some(headers), true) = (headers, previous != next) {
                provider.insert("headers".to_owned(), Value::Object(headers));
                changed = true;
            }

            if let Some(models) = provider.get_mut("models").and_then(Value::as_array_mut) {
                for model in models.iter_mut().filter_map(Value::as_object_mut) {
                    let normalized = normalize_thinking_level_map(
                        model.get("thinkingLevelMap").and_then(Value::as_object),
                    );
                    match normalized {
                        None if model.contains_key("thinkingLevelMap") => {
                            model.shift_remove("thinkingLevelMap");
                            changed = true;
                        }
                        Some(map) => {
                            let previous = model
                                .get("thinkingLevelMap")
                                .map(|value| serde_json::to_string(value).unwrap());
                            let next = serde_json::to_string(&Value::Object(map.clone())).unwrap();
                            if previous.as_deref() != Some(next.as_str()) {
                                model.insert("thinkingLevelMap".to_owned(), Value::Object(map));
                                changed = true;
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    json!({"data":data,"changed":changed})
}

/// `customProviderConfigFromJson`: stored runtime JSON projected back into edit form data.
pub fn custom_provider_config_from_json(
    provider: &str,
    stored: Option<&Map<String, Value>>,
) -> Option<Map<String, Value>> {
    let stored = stored?;
    let mut output = Map::new();
    output.insert("provider".to_owned(), provider.into());
    output.insert(
        "name".to_owned(),
        nullish_or(stored.get("name"), provider.into()),
    );
    output.insert(
        "baseUrl".to_owned(),
        nullish_or(stored.get("baseUrl"), "".into()),
    );
    output.insert(
        "api".to_owned(),
        nullish_or(stored.get("api"), DEFAULT_CUSTOM_API.into()),
    );
    output.insert(
        "authHeader".to_owned(),
        nullish_or(stored.get("authHeader"), true.into()),
    );
    if let Some(headers) =
        strip_client_header_overrides(stored.get("headers").and_then(Value::as_object))
    {
        output.insert("headers".to_owned(), headers.into());
    }
    if let Some(compat) = stored.get("compat").filter(|value| truthy(Some(value))) {
        output.insert("compat".to_owned(), compat.clone());
    }

    let mut models = Vec::new();
    for model in stored
        .get("models")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        let mut item = Map::new();
        item.insert(
            "id".to_owned(),
            model.get("id").cloned().unwrap_or(Value::Null),
        );
        item.insert(
            "name".to_owned(),
            nullish_or(
                model.get("name"),
                model.get("id").cloned().unwrap_or(Value::Null),
            ),
        );
        for key in ["api", "baseUrl"] {
            if let Some(value) = model.get(key).filter(|value| truthy(Some(value))) {
                item.insert(key.to_owned(), value.clone());
            }
        }
        if let Some(headers) =
            strip_client_header_overrides(model.get("headers").and_then(Value::as_object))
        {
            item.insert("headers".to_owned(), headers.into());
        }
        item.insert(
            "reasoning".to_owned(),
            truthy(model.get("reasoning")).into(),
        );
        item.insert(
            "input".to_owned(),
            normalize_model_input_kinds(
                model
                    .get("input")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice),
            )
            .into(),
        );
        for key in ["contextWindow", "maxTokens"] {
            if let Some(value) = model.get(key) {
                item.insert(key.to_owned(), value.clone());
            }
        }
        for key in ["cost", "compat", "thinkingLevelMap"] {
            if let Some(value) = model.get(key).filter(|value| truthy(Some(value))) {
                item.insert(key.to_owned(), value.clone());
            }
        }
        models.push(Value::Object(item));
    }
    output.insert("models".to_owned(), models.into());
    Some(output)
}

fn existing_value<'a>(existing: Option<&'a Map<String, Value>>, key: &str) -> Option<&'a Value> {
    existing.and_then(|existing| existing.get(key))
}

/// Values serialized into a `model_provider_configs` row by `upsertProviderConfig`.
pub fn provider_config_write_values(
    input: &Map<String, Value>,
    existing: Option<&Map<String, Value>>,
) -> Map<String, Value> {
    let headers_json = input
        .get("headers")
        .and_then(Value::as_object)
        .filter(|headers| truthy(Some(&Value::Object((*headers).clone()))) && !headers.is_empty())
        .map(|headers| serde_json::to_string(headers).unwrap())
        .or_else(|| {
            existing_value(existing, "headers_json")
                .and_then(Value::as_str)
                .map(str::to_owned)
        });

    let mut output = Map::new();
    output.insert(
        "baseUrl".to_owned(),
        nullish_or(
            input.get("baseUrl"),
            existing_value(existing, "base_url")
                .cloned()
                .unwrap_or(Value::Null),
        ),
    );
    output.insert(
        "api".to_owned(),
        nullish_or(
            input.get("api"),
            existing_value(existing, "api")
                .cloned()
                .unwrap_or(Value::Null),
        ),
    );
    output.insert(
        "authHeader".to_owned(),
        input.get("authHeader").map_or_else(
            || {
                existing_value(existing, "auth_header")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
                    .into()
            },
            |value| i64::from(truthy(Some(value))).into(),
        ),
    );
    output.insert(
        "headersJson".to_owned(),
        headers_json.map_or(Value::Null, Into::into),
    );
    output
}

/// `normalizeThinkingLevel`.
pub fn normalize_thinking_level(value: Option<&str>) -> &'static str {
    match value {
        Some("minimal") => "minimal",
        Some("low") => "low",
        Some("medium") => "medium",
        Some("high") => "high",
        Some("xhigh") => "xhigh",
        Some("max") => "max",
        _ => "off",
    }
}

/// `normalizeThinkingVariant`.
pub fn normalize_thinking_variant(value: Option<&str>) -> Option<String> {
    value
        .map(trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// `isModelEnabled` for a boolean/nullable pure input.
pub fn is_model_enabled(provider: &str, enabled: Option<bool>) -> bool {
    ordering::is_model_enabled(provider, enabled.map(i64::from))
}

fn truthy_json_number(value: Option<&Value>) -> bool {
    truthy(value)
}

/// Values serialized into a `model_configs` row by `upsertModelConfig`.
pub fn model_config_write_values(
    input: &Map<String, Value>,
    existing: Option<&Map<String, Value>>,
) -> Map<String, Value> {
    let provider = input.get("provider").and_then(Value::as_str).unwrap_or("");
    let existing_enabled =
        existing_value(existing, "enabled").map(|value| truthy_json_number(Some(value)));
    let fallback_enabled = is_model_enabled(provider, existing_enabled);

    let mut output = Map::new();
    output.insert(
        "enabled".to_owned(),
        i64::from(if is_nullish(input.get("enabled")) {
            fallback_enabled
        } else {
            truthy(input.get("enabled"))
        })
        .into(),
    );
    output.insert(
        "contextWindow".to_owned(),
        nullish_or(
            input.get("contextWindow"),
            existing_value(existing, "context_window")
                .cloned()
                .unwrap_or(Value::Null),
        ),
    );
    output.insert(
        "maxTokens".to_owned(),
        nullish_or(
            input.get("maxTokens"),
            existing_value(existing, "max_tokens")
                .cloned()
                .unwrap_or(Value::Null),
        ),
    );
    output.insert(
        "reasoning".to_owned(),
        i64::from(if is_nullish(input.get("reasoning")) {
            truthy(existing_value(existing, "reasoning"))
        } else {
            truthy(input.get("reasoning"))
        })
        .into(),
    );
    let thinking_level_input = if is_nullish(input.get("thinkingLevel")) {
        existing_value(existing, "thinking_level").and_then(Value::as_str)
    } else {
        input.get("thinkingLevel").and_then(Value::as_str)
    };
    output.insert(
        "thinkingLevel".to_owned(),
        normalize_thinking_level(thinking_level_input).into(),
    );
    let thinking_variant_input = if is_nullish(input.get("thinkingVariant")) {
        existing_value(existing, "thinking_variant").and_then(Value::as_str)
    } else {
        input.get("thinkingVariant").and_then(Value::as_str)
    };
    output.insert(
        "thinkingVariant".to_owned(),
        normalize_thinking_variant(thinking_variant_input).map_or(Value::Null, Into::into),
    );
    let thinking_map_json = if input.contains_key("thinkingLevelMap") {
        if input.get("thinkingLevelMap").is_some_and(Value::is_null) {
            Value::Null
        } else {
            serde_json::to_string(input.get("thinkingLevelMap").unwrap())
                .unwrap()
                .into()
        }
    } else {
        existing_value(existing, "thinking_level_map_json")
            .cloned()
            .unwrap_or(Value::Null)
    };
    output.insert("thinkingLevelMapJson".to_owned(), thinking_map_json);
    output
}

/// `providerSortIndex`; unknown providers use JavaScript's `Number.MAX_SAFE_INTEGER`.
pub fn provider_sort_index(provider: &str) -> u64 {
    ordering::provider_sort_index(provider)
}
