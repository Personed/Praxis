use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use rusqlite::OptionalExtension;
use serde_json::{Map, Value};
use std::fs;
use std::sync::Arc;

pub const MODEL_CONFIG_PLUGIN_ID: &str = "@modus/model-config";
pub const CAPABILITY_CUSTOM_PROVIDER_CONFIG: &str = "model-config.custom-provider-config";
pub const CAPABILITY_PROVIDER_CONNECTION_METHODS: &str = "model-config.provider-connection-methods";
const CAPABILITIES: [&str; 2] = [CAPABILITY_CUSTOM_PROVIDER_CONFIG, CAPABILITY_PROVIDER_CONNECTION_METHODS];
const PROVIDER_CONNECTION_PROBE_CHANNEL: &str = "model:provider-connection-probe";
const DEFAULT_CUSTOM_API: &str = "openai-completions";
const MANAGED_HEADER_KEYS: [&str; 10] = [
  "User-Agent",
  "X-Stainless-Arch",
  "X-Stainless-Lang",
  "X-Stainless-OS",
  "X-Stainless-Package-Version",
  "X-Stainless-Retry-Count",
  "X-Stainless-Runtime",
  "X-Stainless-Runtime-Version",
  "X-Stainless-Timeout",
  "x-goog-api-client",
];

fn invalid() -> PluginError {
  PluginError::execution("Invalid IPC payload for model:custom-provider-config: expected non-empty string")
}

fn strip_client_header_overrides(headers: Option<&Map<String, Value>>) -> Option<Map<String, Value>> {
  let stripped = headers?
    .iter()
    .filter(|(key, _)| !MANAGED_HEADER_KEYS.contains(&key.as_str()))
    .map(|(key, value)| (key.clone(), value.clone()))
    .collect::<Map<_, _>>();
  (!stripped.is_empty()).then_some(stripped)
}

fn normalize_input(input: Option<&Value>) -> Value {
  let mut values: Vec<&str> = Vec::new();
  if let Some(items) = input.and_then(Value::as_array).filter(|items| !items.is_empty()) {
    for item in items.iter().filter_map(Value::as_str) {
      if !values.contains(&item) {
        values.push(item);
      }
    }
  }
  if !values.contains(&"text") {
    values.push("text");
  }
  Value::Array(
    values
      .into_iter()
      .filter(|kind| matches!(*kind, "text" | "image"))
      .map(|kind| Value::String(kind.to_string()))
      .collect(),
  )
}

fn copy_key(target: &mut Map<String, Value>, source: &Map<String, Value>, key: &str) {
  if let Some(value) = source.get(key) {
    target.insert(key.to_string(), value.clone());
  }
}

fn custom_provider_config_from_json(document: &Value, provider: &str) -> Value {
  let Some(stored) = document.get("providers").and_then(Value::as_object).and_then(|providers| providers.get(provider)).and_then(Value::as_object) else {
    return Value::Null;
  };
  let mut result = Map::new();
  result.insert("provider".to_string(), Value::String(provider.to_string()));
  result.insert("name".to_string(), stored.get("name").and_then(Value::as_str).unwrap_or(provider).into());
  result.insert("baseUrl".to_string(), stored.get("baseUrl").and_then(Value::as_str).unwrap_or("").into());
  result.insert("api".to_string(), stored.get("api").and_then(Value::as_str).unwrap_or(DEFAULT_CUSTOM_API).into());
  result.insert("authHeader".to_string(), Value::Bool(stored.get("authHeader").and_then(Value::as_bool).unwrap_or(true)));
  if let Some(headers) = strip_client_header_overrides(stored.get("headers").and_then(Value::as_object)) {
    result.insert("headers".to_string(), Value::Object(headers));
  }
  copy_key(&mut result, stored, "compat");
  let models = stored
    .get("models")
    .and_then(Value::as_array)
    .map(|models| {
      models
        .iter()
        .filter_map(Value::as_object)
        .map(|model| {
          let mut output = Map::new();
          copy_key(&mut output, model, "id");
          if let Some(name) = model
            .get("name")
            .filter(|value| !value.is_null())
            .or_else(|| model.get("id"))
          {
            output.insert("name".to_string(), name.clone());
          }
          for key in ["api", "baseUrl"] {
            if let Some(value) = model.get(key).filter(|value| value.as_str().is_some_and(|text| !text.is_empty())) {
              output.insert(key.to_string(), value.clone());
            }
          }
          if let Some(headers) = strip_client_header_overrides(model.get("headers").and_then(Value::as_object)) {
            output.insert("headers".to_string(), Value::Object(headers));
          }
          output.insert("reasoning".to_string(), Value::Bool(model.get("reasoning").and_then(Value::as_bool).unwrap_or(false)));
          output.insert("input".to_string(), normalize_input(model.get("input")));
          for key in ["contextWindow", "maxTokens", "cost", "compat", "thinkingLevelMap"] {
            copy_key(&mut output, model, key);
          }
          Value::Object(output)
        })
        .collect::<Vec<_>>()
    })
    .unwrap_or_default();
  result.insert("models".to_string(), Value::Array(models));
  Value::Object(result)
}

fn read_custom_provider_config(provider: &str) -> PluginResult<Value> {
  let provider = provider.trim();
  if provider.is_empty() {
    return Err(invalid());
  }
  let path = crate::plugins::ui_language::user_data_dir().join("pi-agent").join("models.json");
  let document = fs::read_to_string(path)
    .ok()
    .and_then(|text| serde_json::from_str::<Value>(&text).ok())
    .unwrap_or_else(|| serde_json::json!({"providers":{}}));
  Ok(custom_provider_config_from_json(&document, provider))
}

fn provider_source(provider: &str) -> PluginResult<Option<String>> {
  let connection = crate::plugins::sqlite::connect()?;
  let exists = connection.query_row(
    "select exists(select 1 from sqlite_master where type = 'table' and name = 'model_provider_configs')",
    [], |row| row.get::<_, bool>(0),
  ).map_err(|error| PluginError::execution(format!("could not read model providers: {error}")))?;
  if !exists { return Ok(None); }
  connection.query_row("select source from model_provider_configs where provider_id = ?1", [provider], |row| row.get::<_, String>(0))
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read model providers: {error}")))
}

fn shape_connection_methods(provider: &str, source: Option<String>, probe: &Value) -> PluginResult<Value> {
  if !probe.get("known").and_then(Value::as_bool).unwrap_or(false) && source.is_none() {
    return Err(PluginError::execution(format!("Unknown provider: {provider}")));
  }
  if source.as_deref() == Some("custom") { return Ok(serde_json::json!([])); }
  if provider == "commandcode" { return Ok(serde_json::json!([{ "kind": "api-key", "label": "API key" }])); }
  if provider == "antigravity" { return Ok(serde_json::json!([{ "kind": "oauth", "label": "Antigravity" }])); }
  let mut methods = vec![serde_json::json!({ "kind": "api-key", "label": "API key" })];
  if let Some(oauth) = probe.get("oauthProviders").and_then(Value::as_array)
    .and_then(|providers| providers.iter().find(|entry| entry.get("id").and_then(Value::as_str) == Some(provider)))
    .and_then(|entry| entry.get("name").and_then(Value::as_str)) {
    methods.push(serde_json::json!({ "kind": "oauth", "label": oauth }));
  }
  Ok(Value::Array(methods))
}

fn connection_methods(context: Value) -> PluginResult<Value> {
  let probe = crate::plugins::sidecar_rpc::invoke(PROVIDER_CONNECTION_PROBE_CHANNEL, vec![context.clone()])?;
  let Some(provider) = context.as_str().map(str::trim).filter(|provider| !provider.is_empty()) else {
    return Err(PluginError::execution("Invalid IPC payload for model:provider-connection-methods: expected non-empty string"));
  };
  shape_connection_methods(provider, provider_source(provider)?, &probe)
}

struct ProviderConnectionMethodsCapability;
impl CapabilityImplementation for ProviderConnectionMethodsCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { crate::plugins::sidecar_rpc::run_blocking(move || connection_methods(context)).await })
  }
}

struct CustomProviderConfigCapability;

impl CapabilityImplementation for CustomProviderConfigCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      let provider = context.as_str().ok_or_else(invalid)?;
      read_custom_provider_config(provider)
    })
  }
}

pub struct ModelConfigPlugin;

impl ModusPlugin for ModelConfigPlugin {
  fn manifest(&self) -> PluginManifest {
    PluginManifest {
      id: MODEL_CONFIG_PLUGIN_ID.to_string(),
      name: "Modus model configuration".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Read custom model provider configuration".to_string(),
      trust_level: TrustLevel::Core,
      provides: CAPABILITIES.iter().map(|capability| modus_plugin_core::CapabilityProvision {
        capability: (*capability).to_string(),
        api_version: "1.0.0".to_string(),
        config: None,
      }).collect(),
      requires: PluginRequirements { modus: ">=0.2.0".to_string(), capabilities: Vec::new(), plugins: Vec::new() },
      permissions: PluginPermissions {
        filesystem: Some(modus_plugin_core::FilesystemPermissions {
          read: vec!["$USER_DATA/pi-agent/models.json".to_string()],
          write: Vec::new(),
        }),
        ..PluginPermissions::default()
      },
    }
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES.iter().map(|capability| PluginCapabilityProvider {
      capability_id: (*capability).to_string(), capability_api_version: "1.0.0".to_string(),
      implementation: if *capability == CAPABILITY_PROVIDER_CONNECTION_METHODS { Arc::new(ProviderConnectionMethodsCapability) } else { Arc::new(CustomProviderConfigCapability) },
    }).collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn shapes_connection_methods_like_the_model_service() {
    let probe = serde_json::json!({"known":true,"oauthProviders":[{"id":"anthropic","name":"Anthropic (Claude Pro/Max)"}]});
    assert_eq!(
      shape_connection_methods("anthropic", None, &probe).unwrap(),
      serde_json::json!([{"kind":"api-key","label":"API key"},{"kind":"oauth","label":"Anthropic (Claude Pro/Max)"}])
    );
    assert_eq!(shape_connection_methods("commandcode", None, &probe).unwrap(), serde_json::json!([{"kind":"api-key","label":"API key"}]));
    assert_eq!(shape_connection_methods("antigravity", None, &probe).unwrap(), serde_json::json!([{"kind":"oauth","label":"Antigravity"}]));
    assert_eq!(shape_connection_methods("custom", Some("custom".into()), &probe).unwrap(), serde_json::json!([]));
  }

  #[test]
  fn unknown_provider_error_uses_trimmed_provider() {
    let error = shape_connection_methods("missing", None, &serde_json::json!({"known":false,"oauthProviders":[]})).unwrap_err();
    assert_eq!(error.to_string(), "Unknown provider: missing");
  }

  #[test]
  fn projects_custom_provider_and_strips_managed_headers() {
    let document = serde_json::json!({"providers":{"custom":{"name":"Custom","baseUrl":"https://api","authHeader":false,"headers":{"User-Agent":"managed","X-Test":"keep"},"models":[{"id":"m","headers":{"x-goog-api-client":"managed","X-Model":"keep"},"reasoning":true,"input":["image","other"],"contextWindow":100}]}}});
    let value = custom_provider_config_from_json(&document, "custom");
    assert_eq!(value["api"], "openai-completions");
    assert_eq!(value["headers"], serde_json::json!({"X-Test":"keep"}));
    assert_eq!(value["models"][0]["headers"], serde_json::json!({"X-Model":"keep"}));
    assert_eq!(value["models"][0]["input"], serde_json::json!(["image","text"]));
    assert_eq!(value["models"][0]["reasoning"], true);
  }

  #[test]
  fn missing_provider_is_null_and_defaults_are_preserved() {
    let document = serde_json::json!({"providers":{"custom":{"models":[{"id":"m"}]}}});
    assert_eq!(custom_provider_config_from_json(&document, "missing"), Value::Null);
    let value = custom_provider_config_from_json(&document, "custom");
    assert_eq!(value["name"], "custom");
    assert_eq!(value["baseUrl"], "");
    assert_eq!(value["authHeader"], true);
    assert_eq!(value["models"][0]["name"], "m");
    assert_eq!(value["models"][0]["input"], serde_json::json!(["text"]));
  }
}
