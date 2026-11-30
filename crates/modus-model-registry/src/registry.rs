//! Deterministic assembly of the ephemeral model list that the live pi `ModelRegistry` ends up
//! with after `refreshRegistry()` in `model-service.ts`:
//!
//! 1. bundled pi-ai models with `models.json` provider/model overrides (`loadBuiltInModels`),
//! 2. custom `models.json` models merged by provider+id (`mergeCustomModels`, prebuilt by caller),
//! 3. catalog providers (`catalogProviderConfigsFor` + `registerProvider`), in catalog order,
//! 4. native providers (`nativeProviderRegistrations` + `registerProvider`), in manifest order.
//!
//! Auth-dependent inputs are passed in (OAuth provider ids, Antigravity project id presence).
//! OAuth `modifyModels` hooks run against live credentials and are not applied here.
//! Provider configs mark OAuth with `"oauth": true` instead of the live provider object.

use serde_json::{Map, Value, json};

use crate::ordering::REMOVED_PROVIDER_ID;

const CATALOG_API_KEY: &str = "$MODUS_MODEL_CATALOG_API_KEY";
const COMMANDCODE_API_KEY: &str = "$MODUS_COMMANDCODE_API_KEY";
const COMMANDCODE_API_ID: &str = "commandcode-alpha-generate";
const ANTIGRAVITY_API_ID: &str = "antigravity-cloud-code-assist";

pub type ProviderConfig = (String, Map<String, Value>);

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Some(Value::String(text)) => !text.is_empty(),
        Some(_) => true,
    }
}

fn defined(value: Option<&Value>) -> Option<&Value> {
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
) -> Vec<ProviderConfig> {
    let has_provider = |provider: &str| {
        bundled
            .iter()
            .any(|model| str_field(model, "provider") == Some(provider))
    };
    let supported_api =
        |api: Option<&str>| bundled.iter().any(|model| str_field(model, "api") == api);
    catalog_providers
        .iter()
        .filter_map(|(provider, models)| {
            let local = local_rows.get(provider).filter(|row| !row.is_null());
            if !has_provider(provider)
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
            Some((provider.clone(), config))
        })
        .collect()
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
    let definitions = models_of(config);
    if !definitions.is_empty() {
        models.retain(|model| str_field(model, "provider") != Some(provider));
        for definition in definitions {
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
            let id = str_field(definition, "id").unwrap_or_default();
            let mut model = match model_override(models_json_providers, provider, id) {
                Some(over) => apply_model_override(&model, over),
                None => model,
            };
            if let Some(object) = model.as_object_mut() {
                object.retain(|_, value| !value.is_null());
            }
            models.push(model);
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
        .filter(|(provider, _)| applied.contains(provider))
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

pub struct RegistryInputs<'a> {
    /// Bundled pi-ai models (`builtin::builtin_models` for every provider).
    pub bundled: &'a [Value],
    /// `models.json` `providers` object; empty when the file is absent or invalid.
    pub models_json_providers: &'a Map<String, Value>,
    /// Custom `models.json` models, already built by pi `parseModels`.
    pub custom_models: &'a [Value],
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
}

/// Model list after `refreshRegistry()` + `applyModelCatalog()`, with the errors those throw.
pub fn assemble_registry(inputs: &RegistryInputs) -> Result<AssembledRegistry, String> {
    check_native_provider_collisions(
        inputs.bundled,
        inputs.catalog_providers,
        inputs.native_manifest,
    )?;
    let catalog_configs = catalog_provider_configs(
        inputs.bundled,
        inputs.oauth_provider_ids,
        inputs.catalog_providers,
        inputs.local_rows,
    );
    for (provider, config) in &catalog_configs {
        validate_provider_config(provider, config)?;
    }
    let mut models = merge_custom_models(
        load_built_in_models(inputs.bundled, inputs.models_json_providers),
        inputs.custom_models,
    );
    for (provider, config) in &catalog_configs {
        apply_provider_config(&mut models, provider, config, inputs.models_json_providers);
    }
    for (provider, mut config) in
        native_provider_registrations(inputs.native_manifest, inputs.antigravity_has_project_id)
    {
        if provider == "antigravity" && inputs.oauth_provider_ids.contains(&"antigravity") {
            config.insert("oauth".to_string(), Value::Bool(true));
        }
        validate_provider_config(&provider, &config)?;
        apply_provider_config(
            &mut models,
            &provider,
            &config,
            inputs.models_json_providers,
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
    })
}
