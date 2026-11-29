use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::{Map, Value};
use std::fs;
use std::sync::Arc;

pub const MODEL_CONFIG_PLUGIN_ID: &str = "@modus/model-config";
pub const CAPABILITY_CUSTOM_PROVIDER_CONFIG: &str = "model-config.custom-provider-config";
const CAPABILITIES: [&str; 1] = [CAPABILITY_CUSTOM_PROVIDER_CONFIG];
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
    vec![PluginCapabilityProvider {
      capability_id: CAPABILITY_CUSTOM_PROVIDER_CONFIG.to_string(),
      capability_api_version: "1.0.0".to_string(),
      implementation: Arc::new(CustomProviderConfigCapability),
    }]
  }
}

#[cfg(test)]
mod tests {
  use super::*;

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
