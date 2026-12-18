//! Deterministic assembly of the ephemeral model list that the live pi `ModelRegistry` ends up
//! with after the first `refreshRegistry()` of a process in `model-service.ts`:
//!
//! 1. `models.json` read (`models_json::load_models_json`),
//! 2. bundled pi-ai models with provider/model overrides (`loadBuiltInModels`),
//! 3. custom `models.json` models merged by provider+id (`mergeCustomModels`),
//! 4. OAuth `modifyModels` for stored OAuth credentials (only GitHub Copilot defines one),
//! 5. catalog providers (`catalogProviderConfigsFor` + `registerProvider`), in catalog order,
//! 6. native providers (`nativeProviderRegistrations` + `registerProvider`), in manifest order,
//!
//! plus the request configs, model request headers, auth availability, provider auth status and
//! display names derived from them. Stored credentials, environment and the Vertex ADC file
//! check are inputs; OAuth token refresh, command-backed keys and every writer stay in Node.
//! Provider configs mark OAuth with `"oauth": true` instead of the live provider object.

use serde_json::{Map, Value, json};

use crate::auth_status::{auth_storage_status, has_auth, stored_credential};
use crate::builtin;
use crate::config_value::{self, Env};
use crate::models_json::{ModelsJson, store_model_headers, store_provider_request_config};
use crate::ordering::REMOVED_PROVIDER_ID;

const CATALOG_API_KEY: &str = "$MODUS_MODEL_CATALOG_API_KEY";
const COMMANDCODE_API_KEY: &str = "$MODUS_COMMANDCODE_API_KEY";
const COMMANDCODE_API_ID: &str = "commandcode-alpha-generate";
const ANTIGRAVITY_API_ID: &str = "antigravity-cloud-code-assist";

pub type ProviderConfig = (String, Map<String, Value>);

pub(crate) fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Some(Value::String(text)) => !text.is_empty(),
        Some(_) => true,
    }
}

pub(crate) fn defined(value: Option<&Value>) -> Option<&Value> {
    value.filter(|value| !value.is_null())
}

fn str_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn models_of(config: &Map<String, Value>) -> &[Value] {
    config
        .get("models")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn copy_defined(target: &mut Map<String, Value>, key: &str, value: Option<&Value>) {
    if let Some(value) = defined(value) {
        target.insert(key.to_string(), value.clone());
    }
}

/// Sets `key` like a JS assignment: existing keys keep their position, `undefined` removes it
/// from the JSON projection.
fn assign(target: &mut Map<String, Value>, key: &str, value: Option<Value>) {
    match value {
        Some(value) if !value.is_null() => {
            target.insert(key.to_string(), value);
        }
        _ => {
            target.shift_remove(key);
        }
    }
}

fn spread(base: Option<&Value>, over: Option<&Value>) -> Map<String, Value> {
    let mut merged = base.and_then(Value::as_object).cloned().unwrap_or_default();
    if let Some(over) = over.and_then(Value::as_object) {
        for (key, value) in over {
            merged.insert(key.clone(), value.clone());
        }
    }
    merged
}

/// pi-coding-agent `mergeCompat`.
pub fn merge_compat(base: Option<&Value>, over: Option<&Value>) -> Option<Value> {
    let Some(over_object) = defined(over) else {
        return defined(base).cloned();
    };
    let mut merged = spread(base, Some(over_object));
    for key in [
        "openRouterRouting",
        "vercelGatewayRouting",
        "chatTemplateKwargs",
    ] {
        let base_part = base.and_then(|base| base.get(key));
        let over_part = over_object.get(key);
        if truthy(base_part) || truthy(over_part) {
            merged.insert(key.to_string(), Value::Object(spread(base_part, over_part)));
        }
    }
    Some(Value::Object(merged))
}

/// pi-coding-agent `applyModelOverride` (a `models.json` `modelOverrides` entry).
pub fn apply_model_override(model: &Value, over: &Value) -> Value {
    let mut result = model.as_object().cloned().unwrap_or_default();
    for key in ["name", "reasoning"] {
        if let Some(value) = defined(over.get(key)) {
            result.insert(key.to_string(), value.clone());
        }
    }
    if defined(over.get("thinkingLevelMap")).is_some() {
        let merged = spread(model.get("thinkingLevelMap"), over.get("thinkingLevelMap"));
        result.insert("thinkingLevelMap".to_string(), Value::Object(merged));
    }
    for key in ["input", "contextWindow", "maxTokens"] {
        if let Some(value) = defined(over.get(key)) {
            result.insert(key.to_string(), value.clone());
        }
    }
    if let Some(cost) = over.get("cost").filter(|cost| truthy(Some(cost))) {
        let base = model.get("cost");
        let pick = |key: &str| {
            defined(cost.get(key))
                .or_else(|| base.and_then(|base| defined(base.get(key))))
                .cloned()
        };
        let mut merged = Map::new();
        for key in ["input", "output", "cacheRead", "cacheWrite", "tiers"] {
            if let Some(value) = pick(key) {
                merged.insert(key.to_string(), value);
            }
        }
        result.insert("cost".to_string(), Value::Object(merged));
    }
    let compat = merge_compat(model.get("compat"), over.get("compat"));
    assign(&mut result, "compat", compat);
    Value::Object(result)
}

fn model_override<'a>(
    models_json_providers: &'a Map<String, Value>,
    provider: &str,
    id: &str,
) -> Option<&'a Value> {
    models_json_providers
        .get(provider)?
        .get("modelOverrides")?
        .get(id)
}

/// `ModelRegistry.loadBuiltInModels`: provider `baseUrl`/`compat` and per-model overrides from
/// `models.json` `providers`, applied to the bundled models.
pub fn load_built_in_models(
    bundled: &[Value],
    models_json_providers: &Map<String, Value>,
) -> Vec<Value> {
    bundled
        .iter()
        .map(|original| {
            let provider = str_field(original, "provider").unwrap_or_default();
            let config = models_json_providers.get(provider);
            let mut model = original.clone();
            if let Some(config) = config
                .filter(|config| truthy(config.get("baseUrl")) || truthy(config.get("compat")))
            {
                let object = model.as_object_mut().expect("bundled models are objects");
                let base_url = defined(config.get("baseUrl"))
                    .or_else(|| original.get("baseUrl"))
                    .cloned();
                assign(object, "baseUrl", base_url);
                let compat = merge_compat(original.get("compat"), config.get("compat"));
                assign(object, "compat", compat);
            }
            let id = str_field(original, "id").unwrap_or_default();
            match model_override(models_json_providers, provider, id) {
                Some(over) => apply_model_override(&model, over),
                None => model,
            }
        })
        .collect()
}

/// `ModelRegistry.mergeCustomModels`: custom models replace bundled ones with the same
/// provider+id in place, others are appended.
pub fn merge_custom_models(mut models: Vec<Value>, custom: &[Value]) -> Vec<Value> {
    for model in custom {
        let key = (model.get("provider"), model.get("id"));
        match models
            .iter()
            .position(|existing| (existing.get("provider"), existing.get("id")) == key)
        {
            Some(index) => models[index] = model.clone(),
            None => models.push(model.clone()),
        }
    }
    models
}

fn parse_json_object(text: Option<&str>) -> Value {
    text.filter(|text| !text.is_empty())
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_else(|| json!({}))
}

/// `catalogProviderConfigsFor`. `local_rows` maps provider id to its `provider_configs` row
/// (snake_case columns as stored in SQLite).
pub fn catalog_provider_configs(
    bundled: &[Value],
    oauth_provider_ids: &[&str],
    catalog_providers: &Map<String, Value>,
    local_rows: &Map<String, Value>,
    models_json_providers: &Map<String, Value>,
) -> Vec<ProviderConfig> {
    let has_provider = |provider: &str| {
        bundled
            .iter()
            .any(|model| str_field(model, "provider") == Some(provider))
    };
    let supported_api =
        |api: Option<&str>| bundled.iter().any(|model| str_field(model, "api") == api);
    let mut configs: Vec<ProviderConfig> = catalog_providers
        .iter()
        .filter_map(|(provider, models)| {
            let local = local_rows.get(provider).filter(|row| !row.is_null());
            if provider == "subq"
                || !has_provider(provider)
                || local.and_then(|row| str_field(row, "source")) == Some("custom")
            {
                return None;
            }
            let supported: Vec<&Value> = models
                .as_array()
                .map(|models| {
                    models
                        .iter()
                        .filter(|model| supported_api(str_field(model, "api")))
                        .collect()
                })
                .unwrap_or_default();
            let base_url = supported
                .iter()
                .find_map(|model| model.get("baseUrl").filter(|url| truthy(Some(url))))?;
            let local_base_url = local.and_then(|row| defined(row.get("base_url")));

            let mut config = Map::new();
            config.insert("baseUrl".to_string(), base_url.clone());
            if oauth_provider_ids.contains(&provider.as_str()) {
                config.insert("oauth".to_string(), Value::Bool(true));
            } else {
                config.insert("apiKey".to_string(), Value::from(CATALOG_API_KEY));
            }
            let registered: Vec<Value> = supported
                .iter()
                .map(|model| {
                    let mut entry = Map::new();
                    for key in ["id", "name", "api"] {
                        copy_defined(&mut entry, key, model.get(key));
                    }
                    if truthy(model.get("baseUrl")) {
                        entry.insert(
                            "baseUrl".to_string(),
                            local_base_url.unwrap_or(&model["baseUrl"]).clone(),
                        );
                    }
                    copy_defined(&mut entry, "reasoning", model.get("reasoning"));
                    copy_defined(&mut entry, "input", model.get("input"));
                    let mut cost = Map::new();
                    for key in ["input", "output", "cacheRead", "cacheWrite"] {
                        copy_defined(
                            &mut cost,
                            key,
                            model.get("cost").and_then(|cost| cost.get(key)),
                        );
                    }
                    if let Some(tiers) = model
                        .get("cost")
                        .and_then(|cost| cost.get("tiers"))
                        .filter(|tiers| truthy(Some(tiers)))
                    {
                        cost.insert("tiers".to_string(), tiers.clone());
                    }
                    entry.insert("cost".to_string(), Value::Object(cost));
                    copy_defined(&mut entry, "contextWindow", model.get("contextWindow"));
                    copy_defined(&mut entry, "maxTokens", model.get("maxTokens"));
                    for key in ["thinkingLevelMap", "headers", "compat"] {
                        if let Some(value) = model.get(key).filter(|value| truthy(Some(value))) {
                            entry.insert(key.to_string(), value.clone());
                        }
                    }
                    Value::Object(entry)
                })
                .collect();
            config.insert("models".to_string(), Value::Array(registered));
            apply_provider_overrides(&mut config, local);
            Some((provider.clone(), config))
        })
        .collect();

    let local = local_rows.get("subq").filter(|row| !row.is_null());
    let custom_models = models_json_providers
        .get("subq")
        .and_then(Value::as_object)
        .is_some_and(|config| !models_of(config).is_empty());
    if local.and_then(|row| str_field(row, "source")) != Some("custom") && !custom_models {
        let mut config = serde_json::from_str(include_str!("../../../catalog/subq.json"))
            .expect("bundled SubQ provider must be a JSON object");
        apply_provider_overrides(&mut config, local);
        configs.push(("subq".to_string(), config));
    }
    configs
}

fn apply_provider_overrides(config: &mut Map<String, Value>, local: Option<&Value>) {
    if let Some(local) = local {
        if truthy(local.get("base_url")) {
            config.insert("baseUrl".to_string(), local["base_url"].clone());
        }
        if truthy(local.get("api")) {
            config.insert("api".to_string(), local["api"].clone());
        }
        if truthy(local.get("headers_json")) {
            config.insert(
                "headers".to_string(),
                parse_json_object(str_field(local, "headers_json")),
            );
        }
        config.insert(
            "authHeader".to_string(),
            Value::Bool(truthy(local.get("auth_header"))),
        );
    }
}

/// `nativeProviderRegistrations`: commandcode and antigravity configs from the native manifest
/// (`{ providers: { [id]: { apiId, models } } }`). Antigravity `gemini-cli` quota-route models
/// need a discovered OAuth project id.
pub fn native_provider_registrations(
    manifest: &Value,
    antigravity_has_project_id: bool,
) -> Vec<ProviderConfig> {
    let Some(providers) = manifest.get("providers").and_then(Value::as_object) else {
        return Vec::new();
    };
    providers
        .iter()
        .map(|(provider, entry)| {
            let api = entry.get("apiId").cloned().unwrap_or(Value::Null);
            let commandcode = provider == "commandcode";
            let mut config = Map::new();
            config.insert("api".to_string(), api.clone());
            let base_url = if commandcode {
                "https://api.commandcode.com"
            } else {
                "https://cloudcode-pa.googleapis.com"
            };
            config.insert("baseUrl".to_string(), Value::from(base_url));
            if commandcode {
                config.insert("apiKey".to_string(), Value::from(COMMANDCODE_API_KEY));
            }
            let models: Vec<Value> = entry
                .get("models")
                .and_then(Value::as_array)
                .map_or(&[][..], Vec::as_slice)
                .iter()
                .filter(|model| {
                    provider != "antigravity"
                        || str_field(model, "quotaRoute") != Some("gemini-cli")
                        || antigravity_has_project_id
                })
                .map(|model| {
                    let mut registered = Map::new();
                    copy_defined(&mut registered, "id", model.get("id"));
                    copy_defined(&mut registered, "name", model.get("name"));
                    registered.insert("api".to_string(), api.clone());
                    copy_defined(
                        &mut registered,
                        "reasoning",
                        model.get("reasoningSupported"),
                    );
                    copy_defined(&mut registered, "input", model.get("input"));
                    copy_defined(&mut registered, "contextWindow", model.get("contextWindow"));
                    copy_defined(&mut registered, "maxTokens", model.get("maxOutputTokens"));
                    registered.insert(
                        "cost".to_string(),
                        json!({ "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }),
                    );
                    if let Some(variants) =
                        model.get("reasoningVariants").and_then(Value::as_object)
                        && variants
                            .values()
                            .all(|variant| defined(variant.get("thinkingBudget")).is_none())
                    {
                        let map: Map<String, Value> = variants
                            .iter()
                            .map(|(level, variant)| {
                                let value = defined(variant.get("thinkingLevel"))
                                    .cloned()
                                    .unwrap_or_else(|| Value::from(level.as_str()));
                                (level.clone(), value)
                            })
                            .collect();
                        registered.insert("thinkingLevelMap".to_string(), Value::Object(map));
                    }
                    Value::Object(registered)
                })
                .collect();
            config.insert("models".to_string(), Value::Array(models));
            (provider.clone(), config)
        })
        .collect()
}

/// `assertNoNativeProviderCollisionsFor`, with the same error messages.
pub fn check_native_provider_collisions(
    bundled: &[Value],
    catalog_providers: &Map<String, Value>,
    manifest: &Value,
) -> Result<(), String> {
    if catalog_providers.contains_key(REMOVED_PROVIDER_ID) {
        return Err(format!("Native provider collision: {REMOVED_PROVIDER_ID}"));
    }
    let providers = manifest
        .get("providers")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for (provider, entry) in &providers {
        let expected_api = if provider == "commandcode" {
            COMMANDCODE_API_ID
        } else {
            ANTIGRAVITY_API_ID
        };
        if str_field(entry, "apiId") != Some(expected_api) {
            return Err(format!("Unexpected native API ID for {provider}"));
        }
        let ids_of = |models: Option<&Value>| -> Vec<Value> {
            models
                .and_then(Value::as_array)
                .map(|models| {
                    models
                        .iter()
                        .filter_map(|model| model.get("id").cloned())
                        .collect()
                })
                .unwrap_or_default()
        };
        let mut collision_ids = ids_of(catalog_providers.get(provider));
        collision_ids.extend(
            bundled
                .iter()
                .filter(|model| str_field(model, "provider") == Some(provider))
                .filter_map(|model| model.get("id").cloned()),
        );
        let collision = entry
            .get("models")
            .and_then(Value::as_array)
            .and_then(|models| {
                models
                    .iter()
                    .find(|model| model.get("id").is_some_and(|id| collision_ids.contains(id)))
            });
        if catalog_providers.contains_key(provider) || collision.is_some() {
            let suffix = collision
                .and_then(|model| str_field(model, "id"))
                .map(|id| format!("/{id}"))
                .unwrap_or_default();
            return Err(format!("Native provider collision: {provider}{suffix}"));
        }
    }
    Ok(())
}

/// `validateProviderConfig` checks for registrations that define models.
pub fn validate_provider_config(provider: &str, config: &Map<String, Value>) -> Result<(), String> {
    let models = models_of(config);
    if models.is_empty() {
        return Ok(());
    }
    if !truthy(config.get("baseUrl")) {
        return Err(format!(
            "Provider {provider}: \"baseUrl\" is required when defining models."
        ));
    }
    if !truthy(config.get("apiKey")) && !truthy(config.get("oauth")) {
        return Err(format!(
            "Provider {provider}: \"apiKey\" or \"oauth\" is required when defining models."
        ));
    }
    for model in models {
        if !truthy(model.get("api")) && !truthy(config.get("api")) {
            let id = str_field(model, "id").unwrap_or_default();
            return Err(format!(
                "Provider {provider}, model {id}: no \"api\" specified."
            ));
        }
    }
    Ok(())
}

/// `ModelRegistry.applyProviderConfig` effect on the model list.
pub fn apply_provider_config(
    models: &mut Vec<Value>,
    provider: &str,
    config: &Map<String, Value>,
    models_json_providers: &Map<String, Value>,
) {
    let mut request = RequestState::default();
    apply_provider_registration(
        models,
        &mut request,
        provider,
        config,
        models_json_providers,
        None,
    );
}

/// `providerRequestConfigs` and `modelRequestHeaders` of a registry.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RequestState {
    pub request_configs: Map<String, Value>,
    pub model_headers: Map<String, Value>,
}

/// Full `applyProviderConfig`: request config, model headers, model list and, when the config
/// carries an OAuth provider with `modifyModels`, that hook for a stored OAuth credential.
pub fn apply_provider_registration(
    models: &mut Vec<Value>,
    request: &mut RequestState,
    provider: &str,
    config: &Map<String, Value>,
    models_json_providers: &Map<String, Value>,
    oauth_credential: Option<&Value>,
) {
    store_provider_request_config(&mut request.request_configs, provider, config);
    let definitions = models_of(config);
    if !definitions.is_empty() {
        models.retain(|model| str_field(model, "provider") != Some(provider));
        for definition in definitions {
            let id = str_field(definition, "id").unwrap_or_default();
            let over = model_override(models_json_providers, provider, id);
            let definition_headers = definition.get("headers").filter(|h| truthy(Some(h)));
            let override_headers = over
                .and_then(|over| over.get("headers"))
                .filter(|h| truthy(Some(h)));
            let headers = (definition_headers.is_some() || override_headers.is_some())
                .then(|| Value::Object(spread(definition_headers, override_headers)));
            store_model_headers(&mut request.model_headers, provider, id, headers.as_ref());
            // `undefined` fields stay as null placeholders so overrides keep pi's key positions.
            let field = |value: Option<&Value>| defined(value).cloned().unwrap_or(Value::Null);
            let api = definition
                .get("api")
                .filter(|api| truthy(Some(api)))
                .or_else(|| config.get("api"));
            let base_url = defined(definition.get("baseUrl")).or_else(|| config.get("baseUrl"));
            let mut model = Map::new();
            model.insert("id".to_string(), field(definition.get("id")));
            model.insert("name".to_string(), field(definition.get("name")));
            model.insert("api".to_string(), field(api));
            model.insert("provider".to_string(), Value::from(provider));
            model.insert("baseUrl".to_string(), field(base_url));
            for key in [
                "reasoning",
                "thinkingLevelMap",
                "input",
                "cost",
                "contextWindow",
                "maxTokens",
                "headers",
                "compat",
            ] {
                let value = if key == "headers" {
                    Value::Null
                } else {
                    field(definition.get(key))
                };
                model.insert(key.to_string(), value);
            }
            let model = Value::Object(model);
            let mut model = match model_override(models_json_providers, provider, id) {
                Some(over) => apply_model_override(&model, over),
                None => model,
            };
            if let Some(object) = model.as_object_mut() {
                object.retain(|_, value| !value.is_null());
            }
            models.push(model);
        }
        if truthy(config.get("oauth"))
            && oauth_has_modify_models(provider)
            && let Some(credential) = oauth_credential
        {
            *models = apply_oauth_modify_models(provider, std::mem::take(models), credential);
        }
    } else if truthy(config.get("baseUrl")) || truthy(config.get("headers")) {
        for model in models
            .iter_mut()
            .filter(|model| str_field(model, "provider") == Some(provider))
        {
            if let (Some(object), Some(url)) =
                (model.as_object_mut(), defined(config.get("baseUrl")))
            {
                object.insert("baseUrl".to_string(), url.clone());
            }
        }
    }
}

/// `catalogReasoningCapabilitiesFor`: `provider/id` -> catalog `reasoningCapability`, for
/// providers whose catalog config was applied.
pub fn catalog_reasoning_capabilities(
    catalog_providers: &Map<String, Value>,
    applied: &[String],
) -> Map<String, Value> {
    catalog_providers
        .iter()
        .filter(|(provider, _)| provider.as_str() != "subq" && applied.contains(provider))
        .flat_map(|(provider, models)| {
            models
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(move |model| {
                    let capability = model
                        .get("reasoningCapability")
                        .filter(|value| truthy(Some(value)))?;
                    Some((
                        format!("{provider}/{}", str_field(model, "id")?),
                        capability.clone(),
                    ))
                })
        })
        .collect()
}

fn oauth_has_modify_models(provider: &str) -> bool {
    builtin::builtin_oauth_providers()
        .iter()
        .any(|(id, _, modify)| *id == provider && *modify)
}

/// Stored credential when it is an OAuth one (`cred?.type === "oauth"`).
fn oauth_credential<'a>(auth: &'a Map<String, Value>, provider: &str) -> Option<&'a Value> {
    stored_credential(auth, provider)
        .filter(|credential| str_field(credential, "type") == Some("oauth"))
}

/// The `modifyModels` hook of a built-in OAuth provider. Only GitHub Copilot defines one in the
/// pinned pi-ai; `tests/registry.rs` fails if a pi bump adds another.
pub fn apply_oauth_modify_models(
    provider: &str,
    models: Vec<Value>,
    credential: &Value,
) -> Vec<Value> {
    match provider {
        "github-copilot" => github_copilot_modify_models(models, credential),
        _ => models,
    }
}

/// pi-ai `normalizeDomain`: WHATWG URL hostname, `None` when empty or unparsable.
pub fn normalize_domain(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    let url = if trimmed.contains("://") {
        url::Url::parse(trimmed)
    } else {
        url::Url::parse(&format!("https://{trimmed}"))
    };
    url.ok()
        .map(|url| url.host_str().unwrap_or_default().to_string())
}

/// pi-ai `getGitHubCopilotBaseUrl`.
pub fn github_copilot_base_url(token: Option<&str>, enterprise_domain: Option<&str>) -> String {
    if let Some(token) = token.filter(|token| !token.is_empty()) {
        for (start, _) in token.match_indices("proxy-ep=") {
            let rest = &token[start + "proxy-ep=".len()..];
            let host = &rest[..rest.find(';').unwrap_or(rest.len())];
            if !host.is_empty() {
                let host = host
                    .strip_prefix("proxy.")
                    .map_or_else(|| host.to_string(), |rest| format!("api.{rest}"));
                return format!("https://{host}");
            }
        }
    }
    match enterprise_domain.filter(|domain| !domain.is_empty()) {
        Some(domain) => format!("https://copilot-api.{domain}"),
        None => "https://api.individual.githubcopilot.com".to_string(),
    }
}

/// pi-ai `githubCopilotOAuthProvider.modifyModels`: token/enterprise base URL and, when the
/// credential lists `availableModelIds`, only those models.
pub fn github_copilot_modify_models(models: Vec<Value>, credential: &Value) -> Vec<Value> {
    let domain = credential
        .get("enterpriseUrl")
        .filter(|url| truthy(Some(url)))
        .and_then(Value::as_str)
        .and_then(normalize_domain);
    let base_url = github_copilot_base_url(str_field(credential, "access"), domain.as_deref());
    let available: Option<Vec<&Value>> = credential.get("availableModelIds").map(|ids| {
        ids.as_array()
            .map(|ids| ids.iter().collect())
            .unwrap_or_default()
    });
    models
        .into_iter()
        .filter_map(|mut model| {
            if str_field(&model, "provider") != Some("github-copilot") {
                return Some(model);
            }
            if let Some(available) = &available
                && !model.get("id").is_some_and(|id| available.contains(&id))
            {
                return None;
            }
            if let Some(object) = model.as_object_mut() {
                object.insert("baseUrl".to_string(), Value::from(base_url.as_str()));
            }
            Some(model)
        })
        .collect()
}

pub struct RegistryInputs<'a> {
    /// Bundled pi-ai models (`builtin::builtin_models` for every provider).
    pub bundled: &'a [Value],
    /// `models_json::load_models_json` result for the current `models.json`.
    pub models_json: &'a ModelsJson,
    /// Parsed `auth.json` (`auth_status::parse_auth_json`).
    pub auth: &'a Map<String, Value>,
    /// Active catalog `providers`.
    pub catalog_providers: &'a Map<String, Value>,
    /// `provider_configs` rows keyed by provider id.
    pub local_rows: &'a Map<String, Value>,
    /// Registered OAuth provider ids (pi built-ins plus `antigravity`).
    pub oauth_provider_ids: &'a [&'a str],
    pub native_manifest: &'a Value,
    pub antigravity_has_project_id: bool,
}

pub struct AssembledRegistry {
    pub models: Vec<Value>,
    pub catalog_configs: Vec<ProviderConfig>,
    pub catalog_providers: Vec<String>,
    pub reasoning_capabilities: Map<String, Value>,
    pub request: RequestState,
    /// `ModelRegistry.getError()`.
    pub load_error: Option<String>,
    /// Registered OAuth provider ids, for display names.
    pub oauth_provider_ids: Vec<String>,
}

/// Auth-related environment of a registry query.
pub struct AuthEnv<'a> {
    pub auth: &'a Map<String, Value>,
    /// Providers with a runtime `--api-key` override (none in Praxis).
    pub runtime_api_keys: &'a [&'a str],
    /// Process environment; empty values count as unset.
    pub env: Env<'a>,
    /// Whether the Vertex ADC credentials file exists (`hasVertexAdcCredentials`).
    pub vertex_adc_credentials: bool,
}

impl AssembledRegistry {
    fn provider_api_key(&self, provider: &str) -> Option<&str> {
        self.request
            .request_configs
            .get(provider)
            .and_then(|config| config.get("apiKey"))
            .and_then(Value::as_str)
    }

    /// `ModelRegistry.hasConfiguredAuth` for a provider.
    pub fn has_configured_auth(&self, provider: &str, auth: &AuthEnv) -> bool {
        has_auth(
            provider,
            auth.auth,
            auth.runtime_api_keys.contains(&provider),
            auth.env,
            auth.vertex_adc_credentials,
        ) || self
            .provider_api_key(provider)
            .is_some_and(|key| config_value::is_configured(key, None, auth.env))
    }

    /// `ModelRegistry.getAvailable`.
    pub fn available(&self, auth: &AuthEnv) -> Vec<&Value> {
        self.models
            .iter()
            .filter(|model| {
                self.has_configured_auth(str_field(model, "provider").unwrap_or_default(), auth)
            })
            .collect()
    }

    /// `ModelRegistry.getProviderAuthStatus` (command-backed keys are not executed).
    pub fn provider_auth_status(&self, provider: &str, auth: &AuthEnv) -> Value {
        let status = auth_storage_status(
            provider,
            truthy(auth.auth.get(provider)),
            auth.runtime_api_keys.contains(&provider),
            auth.env,
        );
        if status.get("source").is_some() {
            return status;
        }
        let Some(key) = self
            .provider_api_key(provider)
            .filter(|key| !key.is_empty())
        else {
            return status;
        };
        if config_value::is_command(key) {
            return json!({ "configured": true, "source": "models_json_command" });
        }
        let names = config_value::env_var_names(key);
        if names.is_empty() {
            return json!({ "configured": true, "source": "models_json_key" });
        }
        if config_value::is_configured(key, None, auth.env) {
            json!({ "configured": true, "source": "environment", "label": names.join(", ") })
        } else {
            json!({ "configured": false })
        }
    }

    /// `ModelRegistry.getProviderDisplayName`: registered name, OAuth provider name, pi built-in
    /// display name, then the id.
    pub fn provider_display_name(&self, provider: &str) -> String {
        if let Some(name) = self
            .catalog_configs
            .iter()
            .find(|(id, _)| id == provider)
            .and_then(|(_, config)| config.get("name"))
            .and_then(Value::as_str)
        {
            return name.to_string();
        }
        if provider == "antigravity" && self.oauth_provider_ids.iter().any(|id| id == "antigravity")
        {
            return "Antigravity".to_string();
        }
        if self.oauth_provider_ids.iter().any(|id| id == provider)
            && let Some((_, name, _)) = builtin::builtin_oauth_providers()
                .into_iter()
                .find(|(id, _, _)| *id == provider)
        {
            return name.to_string();
        }
        builtin::builtin_provider_display_name(provider)
            .unwrap_or(provider)
            .to_string()
    }
}

/// Model list after the first `refreshRegistry()` + `applyModelCatalog()` of a process, with the
/// errors those throw. Re-registrations from earlier refreshes (pi keeps them and replays them
/// on `refresh()`) are not modelled.
pub fn assemble_registry(inputs: &RegistryInputs) -> Result<AssembledRegistry, String> {
    // `ModelRegistry.inMemory(authStorage).getAll()`: bundled models after OAuth `modifyModels`.
    let mut bundled_view = inputs.bundled.to_vec();
    for (provider, _, modify) in builtin::builtin_oauth_providers() {
        if modify && let Some(credential) = oauth_credential(inputs.auth, provider) {
            bundled_view = apply_oauth_modify_models(provider, bundled_view, credential);
        }
    }
    check_native_provider_collisions(
        &bundled_view,
        inputs.catalog_providers,
        inputs.native_manifest,
    )?;
    let catalog_configs = catalog_provider_configs(
        &bundled_view,
        inputs.oauth_provider_ids,
        inputs.catalog_providers,
        inputs.local_rows,
        &inputs.models_json.providers,
    );
    for (provider, config) in &catalog_configs {
        validate_provider_config(provider, config)?;
    }
    let overrides = &inputs.models_json.providers;
    let mut models = merge_custom_models(
        load_built_in_models(inputs.bundled, overrides),
        &inputs.models_json.models,
    );
    for (provider, _, modify) in builtin::builtin_oauth_providers() {
        if modify && let Some(credential) = oauth_credential(inputs.auth, provider) {
            models = apply_oauth_modify_models(provider, models, credential);
        }
    }
    let mut request = RequestState {
        request_configs: inputs.models_json.request_configs.clone(),
        model_headers: inputs.models_json.model_headers.clone(),
    };
    for (provider, config) in &catalog_configs {
        apply_provider_registration(
            &mut models,
            &mut request,
            provider,
            config,
            overrides,
            oauth_credential(inputs.auth, provider),
        );
    }
    for (provider, mut config) in
        native_provider_registrations(inputs.native_manifest, inputs.antigravity_has_project_id)
    {
        if provider == "antigravity" && inputs.oauth_provider_ids.contains(&"antigravity") {
            config.insert("oauth".to_string(), Value::Bool(true));
        }
        validate_provider_config(&provider, &config)?;
        apply_provider_registration(
            &mut models,
            &mut request,
            &provider,
            &config,
            overrides,
            None,
        );
    }
    let catalog_providers: Vec<String> = catalog_configs
        .iter()
        .map(|(provider, _)| provider.clone())
        .collect();
    let reasoning_capabilities =
        catalog_reasoning_capabilities(inputs.catalog_providers, &catalog_providers);
    Ok(AssembledRegistry {
        models,
        catalog_configs,
        catalog_providers,
        reasoning_capabilities,
        request,
        load_error: inputs.models_json.error.clone(),
        oauth_provider_ids: inputs
            .oauth_provider_ids
            .iter()
            .map(|id| id.to_string())
            .collect(),
    })
}
