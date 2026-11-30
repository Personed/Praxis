//! Read side of `models.json` in pi-coding-agent `ModelRegistry.loadCustomModels`:
//! `stripJsonComments`, the TypeBox `ModelsConfigSchema` check with its error text,
//! `validateConfig`, request configs, model request headers and `parseModels`.
//! The file content is passed in; every `models.json` writer stays in Node.

use serde_json::{Map, Value, json};

use crate::builtin;
use crate::registry::{defined, merge_compat, truthy};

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

fn is_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// End (exclusive) of the JS regex `"(?:\\.|[^"\\])*"` matched at `start`.
fn string_end(chars: &[char], start: usize) -> Option<usize> {
    let mut index = start + 1;
    while index < chars.len() {
        match chars[index] {
            '\\' => {
                if chars
                    .get(index + 1)
                    .is_some_and(|c| !is_line_terminator(*c))
                {
                    index += 2;
                } else {
                    return None;
                }
            }
            '"' => return Some(index + 1),
            _ => index += 1,
        }
    }
    None
}

/// pi-coding-agent `stripJsonComments`: drops `//` line comments and trailing commas outside
/// strings, with the same regex semantics.
pub fn strip_json_comments(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut first = Vec::with_capacity(chars.len());
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '"'
            && let Some(end) = string_end(&chars, index)
        {
            first.extend_from_slice(&chars[index..end]);
            index = end;
        } else if chars[index] == '/' && chars.get(index + 1) == Some(&'/') {
            while index < chars.len() && chars[index] != '\n' {
                index += 1;
            }
        } else {
            first.push(chars[index]);
            index += 1;
        }
    }
    let mut output = String::with_capacity(first.len());
    let mut index = 0;
    while index < first.len() {
        if first[index] == '"'
            && let Some(end) = string_end(&first, index)
        {
            output.extend(&first[index..end]);
            index = end;
            continue;
        }
        if first[index] == ',' {
            let mut tail = index + 1;
            while tail < first.len() && is_js_space(first[tail]) {
                tail += 1;
            }
            if matches!(first.get(tail), Some('}' | ']')) {
                output.extend(&first[index + 1..=tail]);
                index = tail + 1;
                continue;
            }
        }
        output.push(first[index]);
        index += 1;
    }
    output
}

fn ty(name: &str) -> Value {
    json!({ "type": name })
}

fn min1() -> Value {
    json!({ "type": "string", "minLength": 1 })
}

fn lit(value: &str) -> Value {
    json!({ "type": "string", "const": value })
}

fn union(options: Vec<Value>) -> Value {
    json!({ "anyOf": options })
}

fn array(items: Value) -> Value {
    json!({ "type": "array", "items": items })
}

fn record(values: Value) -> Value {
    json!({ "type": "object", "patternProperties": { "^.*$": values } })
}

fn object(properties: Vec<(&str, Value)>, required: &[&str]) -> Value {
    let mut schema = Map::new();
    schema.insert("type".into(), "object".into());
    if !required.is_empty() {
        schema.insert("required".into(), json!(required));
    }
    let properties: Map<String, Value> = properties
        .into_iter()
        .map(|(key, value)| (key.to_string(), value))
        .collect();
    schema.insert("properties".into(), Value::Object(properties));
    Value::Object(schema)
}

fn booleans(keys: &[&'static str]) -> Vec<(&'static str, Value)> {
    keys.iter().map(|key| (*key, ty("boolean"))).collect()
}

/// pi-coding-agent `ModelsConfigSchema` as TypeBox compiles it to JSON Schema.
pub fn models_config_schema() -> Value {
    let percentiles = object(
        ["p50", "p75", "p90", "p99"]
            .iter()
            .map(|key| (*key, ty("number")))
            .collect(),
        &[],
    );
    let strings = || array(ty("string"));
    let number_or_string = || union(vec![ty("number"), ty("string")]);
    let open_router = object(
        vec![
            ("allow_fallbacks", ty("boolean")),
            ("require_parameters", ty("boolean")),
            ("data_collection", union(vec![lit("deny"), lit("allow")])),
            ("zdr", ty("boolean")),
            ("enforce_distillable_text", ty("boolean")),
            ("order", strings()),
            ("only", strings()),
            ("ignore", strings()),
            ("quantizations", strings()),
            (
                "sort",
                union(vec![
                    ty("string"),
                    object(
                        vec![
                            ("by", ty("string")),
                            ("partition", union(vec![ty("string"), ty("null")])),
                        ],
                        &[],
                    ),
                ]),
            ),
            (
                "max_price",
                object(
                    ["prompt", "completion", "image", "audio", "request"]
                        .iter()
                        .map(|key| (*key, number_or_string()))
                        .collect(),
                    &[],
                ),
            ),
            (
                "preferred_min_throughput",
                union(vec![ty("number"), percentiles.clone()]),
            ),
            (
                "preferred_max_latency",
                union(vec![ty("number"), percentiles]),
            ),
        ],
        &[],
    );
    let vercel = object(vec![("only", strings()), ("order", strings())], &[]);
    let thinking_value = || union(vec![ty("string"), ty("null")]);
    let thinking_map = object(
        ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
            .iter()
            .map(|key| (*key, thinking_value()))
            .collect(),
        &[],
    );
    let kwarg = union(vec![
        union(vec![ty("string"), ty("number"), ty("boolean"), ty("null")]),
        object(
            vec![
                (
                    "$var",
                    union(vec![lit("thinking.enabled"), lit("thinking.effort")]),
                ),
                ("omitWhenOff", ty("boolean")),
            ],
            &["$var"],
        ),
    ]);
    let mut completions = booleans(&[
        "supportsStore",
        "supportsDeveloperRole",
        "supportsReasoningEffort",
        "supportsUsageInStreaming",
    ]);
    completions.push((
        "maxTokensField",
        union(vec![lit("max_completion_tokens"), lit("max_tokens")]),
    ));
    completions.extend(booleans(&[
        "requiresToolResultName",
        "requiresAssistantAfterToolResult",
        "requiresThinkingAsText",
        "requiresReasoningContentOnAssistantMessages",
    ]));
    completions.push((
        "thinkingFormat",
        union(
            [
                "openai",
                "openrouter",
                "together",
                "deepseek",
                "zai",
                "qwen",
                "chat-template",
                "qwen-chat-template",
                "string-thinking",
                "ant-ling",
            ]
            .iter()
            .map(|value| lit(value))
            .collect(),
        ),
    ));
    completions.push(("chatTemplateKwargs", record(kwarg)));
    completions.push(("cacheControlFormat", lit("anthropic")));
    completions.push(("openRouterRouting", open_router));
    completions.push(("vercelGatewayRouting", vercel));
    completions.extend(booleans(&[
        "supportsStrictMode",
        "supportsLongCacheRetention",
    ]));
    let compat = || {
        union(vec![
            object(completions.clone(), &[]),
            object(
                booleans(&[
                    "supportsDeveloperRole",
                    "sendSessionIdHeader",
                    "supportsLongCacheRetention",
                ]),
                &[],
            ),
            object(
                booleans(&[
                    "supportsEagerToolInputStreaming",
                    "supportsLongCacheRetention",
                    "sendSessionAffinityHeaders",
                    "supportsCacheControlOnTools",
                    "forceAdaptiveThinking",
                ]),
                &[],
            ),
        ])
    };
    let rates = ["input", "output", "cacheRead", "cacheWrite"];
    let tier = {
        let mut properties = vec![("inputTokensAbove", ty("number"))];
        properties.extend(rates.iter().map(|key| (*key, ty("number"))));
        object(
            properties,
            &[
                "inputTokensAbove",
                "input",
                "output",
                "cacheRead",
                "cacheWrite",
            ],
        )
    };
    let cost = {
        let mut properties: Vec<(&str, Value)> =
            rates.iter().map(|key| (*key, ty("number"))).collect();
        properties.push(("tiers", array(tier.clone())));
        object(properties, &rates)
    };
    let override_cost = {
        let mut properties: Vec<(&str, Value)> =
            rates.iter().map(|key| (*key, ty("number"))).collect();
        properties.push(("tiers", array(tier)));
        object(properties, &[])
    };
    let input = || array(union(vec![lit("text"), lit("image")]));
    let headers = || record(ty("string"));
    let definition = object(
        vec![
            ("id", min1()),
            ("name", min1()),
            ("api", min1()),
            ("baseUrl", min1()),
            ("reasoning", ty("boolean")),
            ("thinkingLevelMap", thinking_map.clone()),
            ("input", input()),
            ("cost", cost),
            ("contextWindow", ty("number")),
            ("maxTokens", ty("number")),
            ("headers", headers()),
            ("compat", compat()),
        ],
        &["id"],
    );
    let model_override = object(
        vec![
            ("name", min1()),
            ("reasoning", ty("boolean")),
            ("thinkingLevelMap", thinking_map),
            ("input", input()),
            ("cost", override_cost),
            ("contextWindow", ty("number")),
            ("maxTokens", ty("number")),
            ("headers", headers()),
            ("compat", compat()),
        ],
        &[],
    );
    let provider = object(
        vec![
            ("name", min1()),
            ("baseUrl", min1()),
            ("apiKey", min1()),
            ("api", min1()),
            ("headers", headers()),
            ("compat", compat()),
            ("authHeader", ty("boolean")),
            ("models", array(definition)),
            ("modelOverrides", record(model_override)),
        ],
        &[],
    );
    object(vec![("providers", record(provider))], &["providers"])
}

#[derive(Debug, Clone, PartialEq)]
pub struct SchemaError {
    pub keyword: &'static str,
    pub instance_path: String,
    pub message: String,
    pub required_properties: Vec<String>,
}

fn type_matches(name: &str, value: &Value) -> bool {
    match name {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "number" => value.is_number(),
        "boolean" => value.is_boolean(),
        "null" => value.is_null(),
        _ => false,
    }
}

fn error(keyword: &'static str, path: &str, message: String) -> SchemaError {
    SchemaError {
        keyword,
        instance_path: path.to_string(),
        message,
        required_properties: Vec::new(),
    }
}

/// TypeBox `ErrorSchema` for the keywords `ModelsConfigSchema` uses, in TypeBox's keyword order.
fn check(schema: &Value, value: &Value, path: &str, errors: &mut Vec<SchemaError>) -> bool {
    let mut ok = true;
    if let Some(name) = schema.get("type").and_then(Value::as_str)
        && !type_matches(name, value)
    {
        ok = false;
        errors.push(error("type", path, format!("must be {name}")));
    }
    if let Some(object) = value.as_object() {
        if let Some(required) = schema.get("required").and_then(Value::as_array) {
            let missing: Vec<String> = required
                .iter()
                .filter_map(Value::as_str)
                .filter(|key| !object.contains_key(*key))
                .map(str::to_string)
                .collect();
            if !missing.is_empty() {
                ok = false;
                let mut required = error(
                    "required",
                    path,
                    format!("must have required properties {}", missing.join(", ")),
                );
                required.required_properties = missing;
                errors.push(required);
            }
        }
        if let Some(patterns) = schema.get("patternProperties").and_then(Value::as_object) {
            for values in patterns.values() {
                // The only pattern is `^.*$`, and `.` does not match line terminators.
                for (key, item) in object
                    .iter()
                    .filter(|(key, _)| !key.chars().any(is_line_terminator))
                {
                    ok &= check(values, item, &format!("{path}/{key}"), errors);
                }
            }
        }
        if let Some(properties) = schema.get("properties").and_then(Value::as_object) {
            for (key, property) in properties {
                if let Some(item) = object.get(key) {
                    ok &= check(property, item, &format!("{path}/{key}"), errors);
                }
            }
        }
    }
    if let (Some(items), Some(array)) = (schema.get("items"), value.as_array()) {
        for (index, item) in array.iter().enumerate() {
            ok &= check(items, item, &format!("{path}/{index}"), errors);
        }
    }
    if let (Some(min), Some(text)) = (
        schema.get("minLength").and_then(Value::as_u64),
        value.as_str(),
    ) && (text.chars().count() as u64) < min
    {
        ok = false;
        errors.push(error(
            "minLength",
            path,
            format!("must not have fewer than {min} characters"),
        ));
    }
    if let Some(expected) = schema.get("const")
        && value != expected
    {
        ok = false;
        errors.push(error(
            "const",
            path,
            "must be equal to constant".to_string(),
        ));
    }
    if let Some(options) = schema.get("anyOf").and_then(Value::as_array) {
        let mut failed = Vec::new();
        let mut matched = false;
        for option in options {
            let mut branch = Vec::new();
            if check(option, value, path, &mut branch) {
                matched = true;
            } else {
                failed.extend(branch);
            }
        }
        if !matched {
            ok = false;
            errors.extend(failed);
            errors.push(error(
                "anyOf",
                path,
                "must match a schema in anyOf".to_string(),
            ));
        }
    }
    ok
}

/// TypeBox default `maxErrors`.
const MAX_ERRORS: usize = 8;

/// `validateModelsConfig.Errors(value)`; empty when the value matches.
pub fn schema_errors(value: &Value) -> Vec<SchemaError> {
    let mut errors = Vec::new();
    check(&models_config_schema(), value, "", &mut errors);
    errors.truncate(MAX_ERRORS);
    errors
}

/// `formatValidationPath`.
pub fn format_validation_path(error: &SchemaError) -> String {
    let path = error
        .instance_path
        .trim_start_matches('/')
        .replace('/', ".");
    if error.keyword == "required"
        && let Some(property) = error.required_properties.first()
    {
        return if path.is_empty() {
            property.clone()
        } else {
            format!("{path}.{property}")
        };
    }
    if path.is_empty() {
        "root".to_string()
    } else {
        path
    }
}

/// `ModelRegistry.validateConfig`, with the same messages.
pub fn validate_config(providers: &Map<String, Value>) -> Result<(), String> {
    let built_in = builtin::builtin_providers();
    for (name, config) in providers {
        let is_built_in = built_in.contains(&name.as_str());
        let has_provider_api = truthy(config.get("api"));
        let models = config
            .get("models")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice);
        let has_model_overrides = config
            .get("modelOverrides")
            .and_then(Value::as_object)
            .is_some_and(|overrides| !overrides.is_empty());
        if models.is_empty() {
            if !truthy(config.get("baseUrl"))
                && !truthy(config.get("headers"))
                && !truthy(config.get("compat"))
                && !has_model_overrides
            {
                return Err(format!(
                    "Provider {name}: must specify \"baseUrl\", \"headers\", \"compat\", \"modelOverrides\", or \"models\"."
                ));
            }
        } else if !is_built_in && !truthy(config.get("baseUrl")) {
            return Err(format!(
                "Provider {name}: \"baseUrl\" is required when defining custom models."
            ));
        }
        for model in models {
            let id = model.get("id").and_then(Value::as_str).unwrap_or_default();
            if !has_provider_api && !truthy(model.get("api")) && !is_built_in {
                return Err(format!(
                    "Provider {name}, model {id}: no \"api\" specified. Set at provider or model level."
                ));
            }
            if id.is_empty() {
                return Err(format!("Provider {name}: model missing \"id\""));
            }
            for (key, label) in [
                ("contextWindow", "contextWindow"),
                ("maxTokens", "maxTokens"),
            ] {
                if defined(model.get(key))
                    .and_then(Value::as_f64)
                    .is_some_and(|value| value <= 0.0)
                {
                    return Err(format!("Provider {name}, model {id}: invalid {label}"));
                }
            }
        }
    }
    Ok(())
}

/// `storeProviderRequestConfig`: auth/header settings kept per provider for request time.
pub fn store_provider_request_config(
    request_configs: &mut Map<String, Value>,
    provider: &str,
    config: &Map<String, Value>,
) {
    if !truthy(config.get("apiKey"))
        && !truthy(config.get("headers"))
        && !truthy(config.get("authHeader"))
    {
        return;
    }
    let mut stored = Map::new();
    for key in ["apiKey", "headers", "authHeader"] {
        if let Some(value) = defined(config.get(key)) {
            stored.insert(key.to_string(), value.clone());
        }
    }
    request_configs.insert(provider.to_string(), Value::Object(stored));
}

/// `storeModelHeaders`: `provider:id` -> headers, removed when empty.
pub fn store_model_headers(
    model_headers: &mut Map<String, Value>,
    provider: &str,
    id: &str,
    headers: Option<&Value>,
) {
    let key = format!("{provider}:{id}");
    match headers
        .and_then(Value::as_object)
        .filter(|headers| !headers.is_empty())
    {
        Some(headers) => {
            model_headers.insert(key, Value::Object(headers.clone()));
        }
        None => {
            model_headers.shift_remove(&key);
        }
    }
}

/// `ModelRegistry.parseModels`: custom models defined in `models.json`.
pub fn parse_models(
    providers: &Map<String, Value>,
    model_headers: &mut Map<String, Value>,
) -> Vec<Value> {
    let mut models = Vec::new();
    for (name, config) in providers {
        let definitions = config
            .get("models")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice);
        if definitions.is_empty() {
            continue;
        }
        let defaults = builtin::builtin_models(name).first();
        for definition in definitions {
            let pick = |key: &str| {
                defined(definition.get(key))
                    .or_else(|| defined(config.get(key)))
                    .or_else(|| defaults.and_then(|model| defined(model.get(key))))
                    .cloned()
            };
            let Some(api) = pick("api").filter(|api| truthy(Some(api))) else {
                continue;
            };
            let Some(base_url) = pick("baseUrl").filter(|url| truthy(Some(url))) else {
                continue;
            };
            let id = definition.get("id").cloned().unwrap_or(Value::Null);
            store_model_headers(
                model_headers,
                name,
                id.as_str().unwrap_or_default(),
                definition.get("headers"),
            );
            let mut model = Map::new();
            model.insert("id".into(), id.clone());
            model.insert(
                "name".into(),
                defined(definition.get("name")).cloned().unwrap_or(id),
            );
            model.insert("api".into(), api);
            model.insert("provider".into(), Value::from(name.as_str()));
            model.insert("baseUrl".into(), base_url);
            model.insert(
                "reasoning".into(),
                defined(definition.get("reasoning"))
                    .cloned()
                    .unwrap_or(Value::Bool(false)),
            );
            if let Some(map) = defined(definition.get("thinkingLevelMap")) {
                model.insert("thinkingLevelMap".into(), map.clone());
            }
            model.insert(
                "input".into(),
                defined(definition.get("input"))
                    .cloned()
                    .unwrap_or_else(|| json!(["text"])),
            );
            model.insert(
                "cost".into(),
                defined(definition.get("cost")).cloned().unwrap_or_else(
                    || json!({ "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }),
                ),
            );
            model.insert(
                "contextWindow".into(),
                defined(definition.get("contextWindow"))
                    .cloned()
                    .unwrap_or(json!(128000)),
            );
            model.insert(
                "maxTokens".into(),
                defined(definition.get("maxTokens"))
                    .cloned()
                    .unwrap_or(json!(16384)),
            );
            if let Some(compat) = merge_compat(config.get("compat"), definition.get("compat")) {
                model.insert("compat".into(), compat);
            }
            models.push(Value::Object(model));
        }
    }
    models
}

/// Result of `loadCustomModels`. On error everything is empty and built-in models still load.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ModelsJson {
    /// Validated `providers` object (provider/model overrides and custom definitions).
    pub providers: Map<String, Value>,
    /// Custom models from `parseModels`.
    pub models: Vec<Value>,
    /// `providerRequestConfigs` after loading the file.
    pub request_configs: Map<String, Value>,
    /// `modelRequestHeaders` after loading the file, keyed `provider:id`.
    pub model_headers: Map<String, Value>,
    /// `ModelRegistry.getError()`.
    pub error: Option<String>,
}

fn failed(error: String) -> ModelsJson {
    ModelsJson {
        error: Some(error),
        ..ModelsJson::default()
    }
}

/// `ModelRegistry.loadCustomModels` for file content (`None` when the file does not exist).
/// `path` only appears in error messages. JSON syntax errors use serde's wording, not V8's.
pub fn load_models_json(content: Option<&str>, path: &str) -> ModelsJson {
    let Some(content) = content else {
        return ModelsJson::default();
    };
    let parsed: Value = match serde_json::from_str(&strip_json_comments(content)) {
        Ok(parsed) => parsed,
        Err(error) => {
            return failed(format!(
                "Failed to parse models.json: {error}\n\nFile: {path}"
            ));
        }
    };
    let errors = schema_errors(&parsed);
    if !errors.is_empty() {
        let lines: Vec<String> = errors
            .iter()
            .map(|error| format!("  - {}: {}", format_validation_path(error), error.message))
            .collect();
        return failed(format!(
            "Invalid models.json schema:\n{}\n\nFile: {path}",
            lines.join("\n")
        ));
    }
    let providers = parsed["providers"].as_object().cloned().unwrap_or_default();
    if let Err(error) = validate_config(&providers) {
        return failed(format!(
            "Failed to load models.json: {error}\n\nFile: {path}"
        ));
    }
    let mut request_configs = Map::new();
    let mut model_headers = Map::new();
    for (name, config) in &providers {
        if let Some(config) = config.as_object() {
            store_provider_request_config(&mut request_configs, name, config);
        }
        if let Some(overrides) = config.get("modelOverrides").and_then(Value::as_object) {
            for (id, model_override) in overrides {
                store_model_headers(&mut model_headers, name, id, model_override.get("headers"));
            }
        }
    }
    let models = parse_models(&providers, &mut model_headers);
    ModelsJson {
        providers,
        models,
        request_configs,
        model_headers,
        error: None,
    }
}
