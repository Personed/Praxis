use serde_json::{Map, Value};

const DEFAULT_CUSTOM_API: &str = "openai-completions";
const DEFAULT_CONTEXT_WINDOW: i64 = 128_000;
const DEFAULT_MAX_TOKENS: i64 = 16_384;
const THINKING_LEVELS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const DEFAULT_PROVIDER_ORDER: [&str; 18] = [
    "anthropic",
    "openai",
    "google",
    "openrouter",
    "zai",
    "xai",
    "groq",
    "mistral",
    "deepseek",
    "cerebras",
    "together",
    "vercel-ai-gateway",
    "github-copilot",
    "amazon-bedrock",
    "cloudflare-workers-ai",
    "cloudflare-ai-gateway",
    "opencode",
    "opencode-go",
];

fn trim(value: &str) -> &str {
    value.trim_matches(|c: char| {
        matches!(
            c,
            '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
                ..='\u{200a}'
                    | '\u{2028}'
                    | '\u{2029}'
                    | '\u{202f}'
                    | '\u{205f}'
                    | '\u{3000}'
                    | '\u{feff}'
        )
    })
}

pub fn sanitize_provider_id(value: &str) -> Result<String, String> {
    let provider = trim(value).to_lowercase();
    let valid = !provider.is_empty()
        && provider
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphanumeric())
        && provider
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if valid {
        Ok(provider)
    } else {
        Err("Provider id must use lowercase letters, numbers, dashes, or underscores.".into())
    }
}

pub fn resolve_base_url_override(value: Option<&str>) -> Result<Option<String>, String> {
    let Some(value) = value else { return Ok(None) };
    let trimmed = trim(value);
    if trimmed.is_empty() {
        return Ok(Some(String::new()));
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Ok(Some(trimmed.into()))
    } else {
        Err("Provider base URL must start with http:// or https://.".into())
    }
}

pub fn sanitize_headers(headers: Option<&Map<String, Value>>) -> Option<Map<String, Value>> {
    let mut out = Map::new();
    for (key, value) in headers? {
        let Some(value) = value.as_str() else {
            continue;
        };
        let key = trim(key).to_owned();
        let value = trim(value).to_owned();
        if !key.is_empty() && !value.is_empty() {
            out.insert(key, value.into());
        }
    }
    (!out.is_empty()).then_some(out)
}

fn stainless_overrides() -> Map<String, Value> {
    [
        ("User-Agent", "Modus/0.1.0"),
        ("X-Stainless-Arch", ""),
        ("X-Stainless-Lang", ""),
        ("X-Stainless-OS", ""),
        ("X-Stainless-Package-Version", ""),
        ("X-Stainless-Retry-Count", ""),
        ("X-Stainless-Runtime", ""),
        ("X-Stainless-Runtime-Version", ""),
        ("X-Stainless-Timeout", ""),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_owned(), v.into()))
    .collect()
}
fn google_overrides() -> Map<String, Value> {
    [("User-Agent", "Modus/0.1.0"), ("x-goog-api-client", "")]
        .into_iter()
        .map(|(k, v)| (k.to_owned(), v.into()))
        .collect()
}
pub fn client_header_overrides_for(api: Option<&str>) -> Option<Map<String, Value>> {
    match api {
        Some("openai-completions" | "openai-responses" | "anthropic-messages") => {
            Some(stainless_overrides())
        }
        Some("google-generative-ai") => Some(google_overrides()),
        _ => None,
    }
}
fn merge_objects(
    base: Option<&Map<String, Value>>,
    overlay: Option<&Map<String, Value>>,
) -> Option<Map<String, Value>> {
    let mut out = base.cloned().unwrap_or_default();
    if let Some(overlay) = overlay {
        for (k, v) in overlay {
            out.insert(k.clone(), v.clone());
        }
    }
    (!out.is_empty()).then_some(out)
}
pub fn apply_client_header_overrides(
    api: Option<&str>,
    headers: Option<&Map<String, Value>>,
) -> Option<Map<String, Value>> {
    let Some(overrides) = client_header_overrides_for(api) else {
        return headers.cloned();
    };
    merge_objects(Some(&overrides), headers)
}

pub fn strip_client_header_overrides(
    headers: Option<&Map<String, Value>>,
) -> Option<Map<String, Value>> {
    let managed =
        merge_objects(Some(&stainless_overrides()), Some(&google_overrides())).unwrap_or_default();
    let mut out = Map::new();
    for (key, value) in headers? {
        if !managed.contains_key(key) {
            out.insert(key.clone(), value.clone());
        }
    }
    (!out.is_empty()).then_some(out)
}

pub fn normalize_thinking_level_map(
    input: Option<&Map<String, Value>>,
) -> Option<Map<String, Value>> {
    let input = input?;
    let mut out = Map::new();
    for level in THINKING_LEVELS {
        match input.get(level) {
            Some(Value::Null) => {
                out.insert(level.into(), Value::Null);
            }
            Some(Value::String(value)) if !trim(value).is_empty() => {
                out.insert(level.into(), trim(value).into());
            }
            _ => {}
        }
    }
    if out.get("off") == Some(&Value::Null)
        && out.get("minimal").and_then(Value::as_str) == Some("minimal")
    {
        out.shift_remove("off");
        out.insert("minimal".into(), Value::Null);
    }
    (!out.is_empty()).then_some(out)
}

pub fn normalize_model_input_kinds(input: Option<&[Value]>) -> Vec<String> {
    let source: Vec<&str> = input
        .filter(|items| !items.is_empty())
        .map(|items| items.iter().filter_map(Value::as_str).collect())
        .unwrap_or_else(|| vec!["text"]);
    let mut out: Vec<&str> = Vec::new();
    for kind in source.into_iter().chain(["text"]) {
        if (kind == "text" || kind == "image") && !out.contains(&kind) {
            out.push(kind);
        }
    }
    out.into_iter().map(str::to_owned).collect()
}
fn nonnegative(value: Option<&Value>) -> Option<f64> {
    value
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0)
}
fn json_number(value: f64) -> Value {
    if value.fract() == 0.0 && value <= i64::MAX as f64 && value >= i64::MIN as f64 {
        Value::from(value as i64)
    } else {
        Value::from(value)
    }
}
pub fn normalize_cost(cost: Option<&Map<String, Value>>) -> Map<String, Value> {
    let get = |key| nonnegative(cost.and_then(|c| c.get(key))).unwrap_or(0.0);
    [
        ("input", get("input")),
        ("output", get("output")),
        ("cacheRead", get("cacheRead")),
        ("cacheWrite", get("cacheWrite")),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_owned(), json_number(v)))
    .collect()
}

pub fn provider_compatibility_to_json(input: &Map<String, Value>) -> Option<Map<String, Value>> {
    merge_objects(
        input.get("compat").and_then(Value::as_object),
        input.get("compatibility").and_then(Value::as_object),
    )
}
pub fn model_compatibility_to_json(input: &Map<String, Value>) -> Option<Map<String, Value>> {
    let compatibility = input.get("compatibility").and_then(Value::as_object);
    let mut structured = Map::new();
    if let Some(format) = compatibility
        .and_then(|c| c.get("thinkingFormat"))
        .and_then(Value::as_str)
        .filter(|v| *v != "none")
    {
        structured.insert("thinkingFormat".into(), format.into());
    }
    if let Some(v) = compatibility
        .and_then(|c| c.get("supportsUsageInStreaming"))
        .and_then(Value::as_bool)
    {
        structured.insert("supportsUsageInStreaming".into(), v.into());
    }
    if compatibility
        .and_then(|c| c.get("forceAdaptiveThinking"))
        .and_then(Value::as_bool)
        == Some(true)
    {
        structured.insert("forceAdaptiveThinking".into(), true.into());
    }
    if compatibility
        .and_then(|c| c.get("allowEmptySignature"))
        .and_then(Value::as_bool)
        == Some(true)
    {
        structured.insert("allowEmptySignature".into(), true.into());
    }
    merge_objects(
        input.get("compat").and_then(Value::as_object),
        Some(&structured),
    )
}

pub fn normalize_custom_model_input(
    input: &Map<String, Value>,
) -> Result<Map<String, Value>, String> {
    let id = trim(input.get("id").and_then(Value::as_str).unwrap_or("")).to_owned();
    if id.is_empty() {
        return Err("Model id is required.".into());
    }
    let mut out = input.clone();
    let name = input
        .get("name")
        .and_then(Value::as_str)
        .map(trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(&id)
        .to_owned();
    out.insert("id".into(), id.into());
    out.insert("name".into(), name.into());
    if let Some(api) = input
        .get("api")
        .and_then(Value::as_str)
        .map(trim)
        .filter(|v| !v.is_empty())
    {
        out.insert("api".into(), api.into());
    }
    if let Some(url) = input
        .get("baseUrl")
        .and_then(Value::as_str)
        .map(trim)
        .filter(|v| !v.is_empty())
    {
        out.insert("baseUrl".into(), url.into());
    }
    if let Some(headers) = sanitize_headers(input.get("headers").and_then(Value::as_object)) {
        out.insert("headers".into(), headers.into());
    }
    if let Some(map) =
        normalize_thinking_level_map(input.get("thinkingLevelMap").and_then(Value::as_object))
    {
        out.insert("thinkingLevelMap".into(), map.into());
    }
    out.insert(
        "contextWindow".into(),
        input
            .get("contextWindow")
            .cloned()
            .unwrap_or_else(|| DEFAULT_CONTEXT_WINDOW.into()),
    );
    out.insert(
        "maxTokens".into(),
        input
            .get("maxTokens")
            .cloned()
            .unwrap_or_else(|| DEFAULT_MAX_TOKENS.into()),
    );
    out.insert(
        "input".into(),
        normalize_model_input_kinds(
            input
                .get("input")
                .and_then(Value::as_array)
                .map(Vec::as_slice),
        )
        .into(),
    );
    out.insert(
        "cost".into(),
        normalize_cost(input.get("cost").and_then(Value::as_object)).into(),
    );
    Ok(out)
}

pub fn custom_provider_api_key_reference(provider: &str) -> String {
    let upper: String = provider
        .chars()
        .flat_map(char::to_uppercase)
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    format!("$MODUS_{upper}_API_KEY")
}
pub fn provider_protocol(provider: &Map<String, Value>) -> String {
    provider
        .get("api")
        .and_then(Value::as_str)
        .or_else(|| {
            provider
                .get("models")
                .and_then(Value::as_array)
                .and_then(|models| {
                    models
                        .iter()
                        .filter_map(|m| m.get("api").and_then(Value::as_str))
                        .next()
                })
        })
        .unwrap_or(DEFAULT_CUSTOM_API)
        .to_owned()
}

pub fn custom_provider_json_config(
    provider: &str,
    input: &Map<String, Value>,
    models: &[Value],
) -> Map<String, Value> {
    let api = input
        .get("api")
        .and_then(Value::as_str)
        .map(trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(DEFAULT_CUSTOM_API);
    let headers = sanitize_headers(input.get("headers").and_then(Value::as_object));
    let provider_compat = provider_compatibility_to_json(input);
    let runtime_headers = apply_client_header_overrides(Some(api), headers.as_ref());
    let mut out = Map::new();
    out.insert(
        "name".into(),
        trim(input.get("name").and_then(Value::as_str).unwrap_or("")).into(),
    );
    out.insert(
        "baseUrl".into(),
        trim(input.get("baseUrl").and_then(Value::as_str).unwrap_or("")).into(),
    );
    out.insert("api".into(), api.into());
    out.insert(
        "apiKey".into(),
        custom_provider_api_key_reference(provider).into(),
    );
    let mut json_models = Vec::new();
    for model in models {
        let mut item = Map::new();
        item.insert("id".into(), model.get("id").cloned().unwrap_or(Value::Null));
        item.insert(
            "name".into(),
            model
                .get("name")
                .cloned()
                .unwrap_or_else(|| model.get("id").cloned().unwrap_or(Value::Null)),
        );
        for key in ["api", "baseUrl"] {
            if let Some(v) = model
                .get(key)
                .and_then(Value::as_str)
                .filter(|v| !v.is_empty())
            {
                item.insert(key.into(), v.into());
            }
        }
        if let Some(headers) = model
            .get("headers")
            .and_then(Value::as_object)
            .filter(|h| !h.is_empty())
        {
            item.insert("headers".into(), headers.clone().into());
        }
        item.insert(
            "reasoning".into(),
            model
                .get("reasoning")
                .and_then(Value::as_bool)
                .unwrap_or(false)
                .into(),
        );
        item.insert(
            "input".into(),
            normalize_model_input_kinds(
                model
                    .get("input")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice),
            )
            .into(),
        );
        item.insert(
            "contextWindow".into(),
            model
                .get("contextWindow")
                .cloned()
                .unwrap_or_else(|| DEFAULT_CONTEXT_WINDOW.into()),
        );
        item.insert(
            "maxTokens".into(),
            model
                .get("maxTokens")
                .cloned()
                .unwrap_or_else(|| DEFAULT_MAX_TOKENS.into()),
        );
        item.insert(
            "cost".into(),
            normalize_cost(model.get("cost").and_then(Value::as_object)).into(),
        );
        if let Some(compat) = model_compatibility_to_json(model.as_object().unwrap()) {
            item.insert("compat".into(), compat.into());
        }
        if let Some(map) = model.get("thinkingLevelMap") {
            item.insert("thinkingLevelMap".into(), map.clone());
        }
        json_models.push(Value::Object(item));
    }
    out.insert("models".into(), json_models.into());
    if let Some(v) = input.get("authHeader").and_then(Value::as_bool) {
        out.insert("authHeader".into(), v.into());
    }
    if let Some(v) = runtime_headers {
        out.insert("headers".into(), v.into());
    }
    if let Some(v) = provider_compat {
        out.insert("compat".into(), v.into());
    }
    out
}

pub fn parse_custom_models_json_text(content: Option<&str>) -> Value {
    content
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_else(|| serde_json::json!({"providers":{}}))
}
pub fn serialize_custom_models_json(data: &Value) -> String {
    format!("{}\n", serde_json::to_string_pretty(data).unwrap())
}
pub fn custom_models_json_with_provider(
    content: Option<&str>,
    provider: &str,
    config: Option<&Value>,
) -> Value {
    let mut data = parse_custom_models_json_text(content);
    if !data.is_object() {
        data = serde_json::json!({"providers":{}})
    }
    if data.get("providers").is_none() {
        data["providers"] = serde_json::json!({});
    }
    if let Some(config) = config {
        data["providers"][provider] = config.clone();
    } else {
        data["providers"]
            .as_object_mut()
            .unwrap()
            .shift_remove(provider);
    }
    data
}

pub fn migrate_custom_provider_runtime_config_data(content: Option<&str>) -> Value {
    let mut data = parse_custom_models_json_text(content);
    if data.get("providers").is_none() {
        return serde_json::json!({"data":data,"changed":false});
    }
    let mut changed = false;
    if let Some(providers) = data.get_mut("providers").and_then(Value::as_object_mut) {
        for provider in providers.values_mut() {
            let protocol = provider_protocol(provider.as_object().unwrap());
            let headers = apply_client_header_overrides(
                Some(&protocol),
                sanitize_headers(provider.get("headers").and_then(Value::as_object)).as_ref(),
            );
            let previous = provider
                .get("headers")
                .map(|v| serde_json::to_string(v).unwrap());
            let next = headers
                .as_ref()
                .map(|v| serde_json::to_string(&Value::Object(v.clone())).unwrap());
            if let (Some(headers), true) = (headers, previous != next) {
                provider["headers"] = Value::Object(headers);
                changed = true;
            }
            if let Some(models) = provider.get_mut("models").and_then(Value::as_array_mut) {
                for model in models {
                    let normalized = normalize_thinking_level_map(
                        model.get("thinkingLevelMap").and_then(Value::as_object),
                    );
                    match normalized {
                        None if model.get("thinkingLevelMap").is_some() => {
                            model
                                .as_object_mut()
                                .unwrap()
                                .shift_remove("thinkingLevelMap");
                            changed = true;
                        }
                        Some(map) => {
                            let previous = model
                                .get("thinkingLevelMap")
                                .map(|v| serde_json::to_string(v).unwrap());
                            let next = serde_json::to_string(&Value::Object(map.clone())).unwrap();
                            if previous.as_deref() != Some(next.as_str()) {
                                model["thinkingLevelMap"] = Value::Object(map);
                                changed = true;
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    serde_json::json!({"data":data,"changed":changed})
}

pub fn custom_provider_config_from_json(
    provider: &str,
    stored: Option<&Map<String, Value>>,
) -> Option<Map<String, Value>> {
    let stored = stored?;
    let mut out = Map::new();
    out.insert("provider".into(), provider.into());
    out.insert(
        "name".into(),
        stored
            .get("name")
            .cloned()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_else(|| provider.into())
            .into(),
    );
    out.insert(
        "baseUrl".into(),
        stored
            .get("baseUrl")
            .and_then(Value::as_str)
            .unwrap_or("")
            .into(),
    );
    out.insert(
        "api".into(),
        stored
            .get("api")
            .and_then(Value::as_str)
            .unwrap_or(DEFAULT_CUSTOM_API)
            .into(),
    );
    out.insert(
        "authHeader".into(),
        stored
            .get("authHeader")
            .and_then(Value::as_bool)
            .unwrap_or(true)
            .into(),
    );
    if let Some(v) = strip_client_header_overrides(stored.get("headers").and_then(Value::as_object))
    {
        out.insert("headers".into(), v.into());
    }
    if let Some(v) = stored.get("compat") {
        out.insert("compat".into(), v.clone());
    }
    let mut models = Vec::new();
    for model in stored
        .get("models")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        let mut item = Map::new();
        item.insert("id".into(), model.get("id").cloned().unwrap_or(Value::Null));
        item.insert(
            "name".into(),
            model
                .get("name")
                .cloned()
                .filter(|v| v.is_string())
                .unwrap_or_else(|| model.get("id").cloned().unwrap_or(Value::Null)),
        );
        for key in ["api", "baseUrl"] {
            if let Some(v) = model.get(key) {
                item.insert(key.into(), v.clone());
            }
        }
        if let Some(v) =
            strip_client_header_overrides(model.get("headers").and_then(Value::as_object))
        {
            item.insert("headers".into(), v.into());
        }
        item.insert(
            "reasoning".into(),
            model
                .get("reasoning")
                .and_then(Value::as_bool)
                .unwrap_or(false)
                .into(),
        );
        item.insert(
            "input".into(),
            normalize_model_input_kinds(
                model
                    .get("input")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice),
            )
            .into(),
        );
        for key in [
            "contextWindow",
            "maxTokens",
            "cost",
            "compat",
            "thinkingLevelMap",
        ] {
            if let Some(v) = model.get(key) {
                item.insert(key.into(), v.clone());
            }
        }
        models.push(Value::Object(item));
    }
    out.insert("models".into(), models.into());
    Some(out)
}

pub fn provider_config_write_values(
    input: &Map<String, Value>,
    existing: Option<&Map<String, Value>>,
) -> Map<String, Value> {
    let get_existing = |key: &str| {
        existing
            .and_then(|e| e.get(key))
            .cloned()
            .unwrap_or(Value::Null)
    };
    let headers_json = input
        .get("headers")
        .and_then(Value::as_object)
        .filter(|h| !h.is_empty())
        .map(|h| serde_json::to_string(h).unwrap())
        .or_else(|| get_existing("headers_json").as_str().map(str::to_owned));
    let mut out = Map::new();
    out.insert(
        "baseUrl".into(),
        input
            .get("baseUrl")
            .cloned()
            .or_else(|| Some(get_existing("base_url")))
            .unwrap_or(Value::Null),
    );
    out.insert(
        "api".into(),
        input
            .get("api")
            .cloned()
            .or_else(|| Some(get_existing("api")))
            .unwrap_or(Value::Null),
    );
    out.insert(
        "authHeader".into(),
        input
            .get("authHeader")
            .and_then(Value::as_bool)
            .map(i64::from)
            .or_else(|| get_existing("auth_header").as_i64())
            .unwrap_or(0)
            .into(),
    );
    out.insert(
        "headersJson".into(),
        headers_json.map_or(Value::Null, Into::into),
    );
    out
}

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
pub fn normalize_thinking_variant(value: Option<&str>) -> Option<String> {
    value.map(trim).filter(|v| !v.is_empty()).map(str::to_owned)
}
pub fn is_model_enabled(provider: &str, enabled: Option<bool>) -> bool {
    provider != "modus" && enabled.unwrap_or(false)
}
pub fn model_config_write_values(
    input: &Map<String, Value>,
    existing: Option<&Map<String, Value>>,
) -> Map<String, Value> {
    let truthy = |value: Option<&Value>| {
        value
            .and_then(|v| v.as_bool().or_else(|| v.as_i64().map(|n| n != 0)))
            .unwrap_or(false)
    };
    let existing_enabled = existing
        .and_then(|e| e.get("enabled"))
        .map(|v| truthy(Some(v)));
    let existing_i64 = |key: &str| {
        existing
            .and_then(|e| e.get(key))
            .cloned()
            .unwrap_or(Value::Null)
    };
    let mut out = Map::new();
    out.insert(
        "enabled".into(),
        i64::from(
            input
                .get("enabled")
                .and_then(Value::as_bool)
                .unwrap_or(is_model_enabled(
                    input.get("provider").and_then(Value::as_str).unwrap_or(""),
                    existing_enabled,
                )),
        )
        .into(),
    );
    out.insert(
        "contextWindow".into(),
        input
            .get("contextWindow")
            .cloned()
            .unwrap_or_else(|| existing_i64("context_window")),
    );
    out.insert(
        "maxTokens".into(),
        input
            .get("maxTokens")
            .cloned()
            .unwrap_or_else(|| existing_i64("max_tokens")),
    );
    out.insert(
        "reasoning".into(),
        i64::from(
            input
                .get("reasoning")
                .and_then(Value::as_bool)
                .unwrap_or_else(|| {
                    existing
                        .and_then(|e| e.get("reasoning"))
                        .map(|v| truthy(Some(v)))
                        .unwrap_or(false)
                }),
        )
        .into(),
    );
    out.insert(
        "thinkingLevel".into(),
        normalize_thinking_level(
            input
                .get("thinkingLevel")
                .and_then(Value::as_str)
                .or_else(|| existing.and_then(|e| e.get("thinking_level").and_then(Value::as_str))),
        )
        .into(),
    );
    out.insert(
        "thinkingVariant".into(),
        normalize_thinking_variant(
            input
                .get("thinkingVariant")
                .and_then(Value::as_str)
                .or_else(|| {
                    existing.and_then(|e| e.get("thinking_variant").and_then(Value::as_str))
                }),
        )
        .map_or(Value::Null, Into::into),
    );
    let map_json = if input.contains_key("thinkingLevelMap") {
        if input.get("thinkingLevelMap").is_some_and(Value::is_null) {
            Value::Null
        } else {
            serde_json::to_string(input.get("thinkingLevelMap").unwrap())
                .unwrap()
                .into()
        }
    } else {
        existing_i64("thinking_level_map_json")
    };
    out.insert("thinkingLevelMapJson".into(), map_json);
    out
}

pub fn provider_sort_index(provider: &str) -> usize {
    DEFAULT_PROVIDER_ORDER
        .iter()
        .position(|p| *p == provider)
        .unwrap_or(usize::MAX)
}
