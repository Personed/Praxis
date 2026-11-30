//! Bundled pi-ai model catalog and pi-coding-agent provider display names, snapshotted at
//! build time by `scripts/generate-pi-builtin-models.mjs` from the pinned pi packages.
//! Static data only: the runtime overlay (remote catalog, `models.json`, OAuth `modifyModels`)
//! is not applied here.

use std::sync::OnceLock;

use serde_json::{Map, Value};

const DATA: &str = include_str!("../data/pi-builtin-models.json");

fn data() -> &'static Map<String, Value> {
    static PARSED: OnceLock<Map<String, Value>> = OnceLock::new();
    PARSED.get_or_init(|| match serde_json::from_str(DATA) {
        Ok(Value::Object(map)) => map,
        _ => panic!("data/pi-builtin-models.json must be a JSON object"),
    })
}

fn section(key: &str) -> &'static Map<String, Value> {
    static EMPTY: OnceLock<Map<String, Value>> = OnceLock::new();
    data()
        .get(key)
        .and_then(Value::as_object)
        .unwrap_or_else(|| EMPTY.get_or_init(Map::new))
}

/// Version of `@earendil-works/pi-ai` the snapshot was generated from.
pub fn pi_ai_version() -> &'static str {
    data()
        .get("piAiVersion")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

/// `getBuiltinProviders()`: provider ids in pi-ai's generated order.
pub fn builtin_providers() -> Vec<&'static str> {
    section("providers").keys().map(String::as_str).collect()
}

/// `getBuiltinModels(provider)`: models in pi-ai's generated order, empty for unknown providers.
pub fn builtin_models(provider: &str) -> &'static [Value] {
    section("providers")
        .get(provider)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// `getBuiltinModel(provider, id)`.
pub fn builtin_model(provider: &str, id: &str) -> Option<&'static Value> {
    builtin_models(provider)
        .iter()
        .find(|model| model.get("id").and_then(Value::as_str) == Some(id))
}

/// Distinct `api` values across bundled models (`supportedApis` in `catalogProviderConfigs`).
pub fn supported_apis() -> Vec<&'static str> {
    let mut apis: Vec<&str> = Vec::new();
    for model in section("providers")
        .values()
        .filter_map(Value::as_array)
        .flatten()
    {
        if let Some(api) = model.get("api").and_then(Value::as_str)
            && !apis.contains(&api)
        {
            apis.push(api);
        }
    }
    apis
}

/// `BUILT_IN_PROVIDER_DISPLAY_NAMES[provider]`, the last fallback of `getProviderDisplayName`
/// before the raw provider id (registered and OAuth provider names take precedence at runtime).
pub fn builtin_provider_display_name(provider: &str) -> Option<&'static str> {
    section("displayNames")
        .get(provider)
        .and_then(Value::as_str)
}

/// Built-in pi-ai OAuth providers (`getOAuthProviders()` before any registration), in order:
/// `(id, name, has modifyModels)`.
pub fn builtin_oauth_providers() -> Vec<(&'static str, &'static str, bool)> {
    data()
        .get("oauthProviders")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice)
        .iter()
        .filter_map(|provider| {
            Some((
                provider.get("id")?.as_str()?,
                provider.get("name")?.as_str()?,
                provider.get("modifyModels")?.as_bool()?,
            ))
        })
        .collect()
}
