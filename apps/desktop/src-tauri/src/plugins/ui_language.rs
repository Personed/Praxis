use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider,
  PluginError, PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult,
  TrustLevel,
};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

pub const UI_LANGUAGE_PLUGIN_ID: &str = "@modus/ui-language";
pub const UI_LANGUAGE_ARGUMENT_PREFIX: &str = "--modus-ui-language=";
pub const UI_LANGUAGE_EVENT: &str = "ui-language:event";

pub const CAPABILITY_GET_STATE: &str = "ui-language.get-state";
pub const CAPABILITY_SET: &str = "ui-language.set";
pub const CAPABILITY_REFRESH: &str = "ui-language.refresh";

const CAPABILITIES: [&str; 3] = [CAPABILITY_GET_STATE, CAPABILITY_SET, CAPABILITY_REFRESH];
const UI_LANGUAGE_FILE_NAME: &str = "ui-language.json";
const DEFAULT_PREFERENCE: &str = "en";
const FALLBACK_LANGUAGE: &str = "en";
static CURRENT_LANGUAGE: OnceLock<Mutex<String>> = OnceLock::new();

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct UiLanguageState {
  preference: String,
  language: String,
  #[serde(rename = "intlLocale")]
  intl_locale: String,
  #[serde(rename = "systemLocales")]
  system_locales: Vec<String>,
}

impl UiLanguageState {
  fn to_value(&self) -> Value {
    serde_json::to_value(self).unwrap_or(Value::Null)
  }
}

fn valid_preference(value: &str) -> bool {
  matches!(value, "system" | "en" | "pt-BR")
}

fn language_parts(tag: &str) -> Option<Vec<String>> {
  let normalized = tag.trim().replace('_', "-");
  if normalized.is_empty() || !normalized.is_ascii() {
    return None;
  }
  let parts: Vec<&str> = normalized.split('-').collect();
  let language = parts.first()?;
  if !(2..=8).contains(&language.len()) || !language.chars().all(|c| c.is_ascii_alphabetic()) {
    return None;
  }
  let mut output = vec![language.to_ascii_lowercase()];
  for part in parts.iter().skip(1) {
    if part.is_empty() || !part.chars().all(|c| c.is_ascii_alphanumeric()) {
      return None;
    }
    let canonical = if part.len() == 2 && part.chars().all(|c| c.is_ascii_alphabetic()) {
      part.to_ascii_uppercase()
    } else if part.len() == 4 && part.chars().all(|c| c.is_ascii_alphabetic()) {
      let mut chars = part.chars();
      format!(
        "{}{}",
        chars.next()?.to_ascii_uppercase(),
        chars.as_str().to_ascii_lowercase()
      )
    } else if part.len() == 3 && part.chars().all(|c| c.is_ascii_digit()) {
      (*part).to_string()
    } else if (5..=8).contains(&part.len()) {
      part.to_ascii_lowercase()
    } else {
      return None;
    };
    output.push(canonical);
  }
  Some(output)
}

fn canonical(tag: &str) -> Option<String> {
  language_parts(tag).map(|parts| parts.join("-"))
}

fn language_of(tag: &str) -> String {
  tag.split('-').next().unwrap_or("").to_ascii_lowercase()
}

fn language_options(id: &str) -> (&'static str, &'static str) {
  match id {
    "pt-BR" => ("pt-BR", "pt-BR"),
    _ => ("en", "en-US"),
  }
}

fn match_system_language(system_locales: &[String]) -> (String, Option<String>) {
  for entry in system_locales {
    let Some(tag) = canonical(entry) else { continue };
    if tag.eq_ignore_ascii_case("en") || language_of(&tag) == "en" {
      return ("en".to_string(), Some(tag));
    }
    if tag.eq_ignore_ascii_case("pt-BR") || language_of(&tag) == "pt" {
      return ("pt-BR".to_string(), Some(tag));
    }
  }
  (FALLBACK_LANGUAGE.to_string(), None)
}

fn os_tag_for_language(id: &str, system_locales: &[String]) -> Option<String> {
  let wanted = language_of(id).to_string();
  system_locales.iter().find_map(|entry| {
    canonical(entry).filter(|tag| language_of(tag) == wanted)
  })
}

pub fn resolve_ui_language(preference: &str, system_locales: &[String]) -> UiLanguageState {
  let locales = system_locales.to_vec();
  if preference != "system" {
    let (language, fallback) = language_options(preference);
    return UiLanguageState {
      preference: preference.to_string(),
      language: language.to_string(),
      intl_locale: os_tag_for_language(preference, &locales).unwrap_or_else(|| fallback.to_string()),
      system_locales: locales,
    };
  }
  let (language, os_tag) = match_system_language(&locales);
  let (_, fallback) = language_options(&language);
  UiLanguageState {
    preference: preference.to_string(),
    language,
    intl_locale: os_tag.unwrap_or_else(|| fallback.to_string()),
    system_locales: locales,
  }
}

pub fn user_data_dir() -> PathBuf {
  if let Some(config) = std::env::var_os("XDG_CONFIG_HOME") {
    return PathBuf::from(config).join("modus");
  }
  dirs::home_dir()
    .unwrap_or_else(|| PathBuf::from("."))
    .join(".config")
    .join("modus")
}

fn remember_current_language(language: &str) {
  if let Ok(mut current) = CURRENT_LANGUAGE.get_or_init(|| Mutex::new(language.to_string())).lock() {
    *current = language.to_string();
  }
}

pub(crate) fn current_language() -> String {
  if let Some(current) = CURRENT_LANGUAGE.get().and_then(|language| language.lock().ok()) {
    return current.clone();
  }
  let preference = read_preference(&user_data_dir().join(UI_LANGUAGE_FILE_NAME));
  resolve_ui_language(&preference, &preferred_system_locales()).language
}

fn preferred_system_locales() -> Vec<String> {
  sys_locale::get_locales().collect()
}

fn read_preference(path: &PathBuf) -> String {
  let Ok(text) = fs::read_to_string(path) else {
    return DEFAULT_PREFERENCE.to_string();
  };
  let Ok(value) = serde_json::from_str::<Value>(&text) else {
    return DEFAULT_PREFERENCE.to_string();
  };
  value
    .get("language")
    .and_then(Value::as_str)
    .filter(|preference| valid_preference(preference))
    .unwrap_or(DEFAULT_PREFERENCE)
    .to_string()
}

fn write_preference(path: &PathBuf, preference: &str) {
  let mut tmp_name = path.as_os_str().to_os_string();
  tmp_name.push(".tmp");
  let tmp = PathBuf::from(tmp_name);
  let write_result = (|| -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
      fs::create_dir_all(parent)?;
    }
    fs::write(&tmp, format!("{{\"language\":\"{preference}\"}}\n"))?;
    fs::rename(&tmp, path)
  })();
  if let Err(error) = write_result {
    log::warn!("[modus] Unable to persist the language preference: {error}");
  }
}

#[derive(Clone)]
pub struct UiLanguageRuntime {
  app: AppHandle,
  file_path: PathBuf,
  state: Arc<Mutex<UiLanguageState>>,
}

impl UiLanguageRuntime {
  pub fn new(app: AppHandle) -> Self {
    Self::with_file_path(app, user_data_dir().join(UI_LANGUAGE_FILE_NAME))
  }

  fn with_file_path(app: AppHandle, file_path: PathBuf) -> Self {
    let preference = read_preference(&file_path);
    let state = resolve_ui_language(&preference, &preferred_system_locales());
    remember_current_language(&state.language);
    Self {
      app,
      file_path,
      state: Arc::new(Mutex::new(state)),
    }
  }

  pub fn current_state(&self) -> Value {
    self
      .state
      .lock()
      .map(|state| state.to_value())
      .unwrap_or(Value::Null)
  }

  pub fn renderer_argument(&self) -> String {
    format!(
      "{}{}",
      UI_LANGUAGE_ARGUMENT_PREFIX,
      serde_json::to_string(&self.current_state()).unwrap_or_else(|_| "null".to_string())
    )
  }

  fn publish_if_changed(&self, next: UiLanguageState) -> PluginResult<Value> {
    let mut state = self
      .state
      .lock()
      .map_err(|_| PluginError::execution("ui language state lock poisoned"))?;
    let changed = *state != next;
    *state = next;
    remember_current_language(&state.language);
    let value = state.to_value();
    drop(state);
    if changed {
      let _ = self.app.emit(UI_LANGUAGE_EVENT, value.clone());
    }
    Ok(value)
  }

  pub fn emit_current(&self) {
    let _ = self.app.emit(UI_LANGUAGE_EVENT, self.current_state());
  }

  pub fn refresh(&self) -> PluginResult<Value> {
    let preference = self
      .state
      .lock()
      .map(|state| state.preference.clone())
      .map_err(|_| PluginError::execution("ui language state lock poisoned"))?;
    self.publish_if_changed(resolve_ui_language(&preference, &preferred_system_locales()))
  }

  fn set(&self, context: Value) -> PluginResult<Value> {
    let object = context.as_object().filter(|object| object.len() == 1);
    let preference = object
      .and_then(|object| object.get("preference"))
      .and_then(Value::as_str)
      .filter(|preference| valid_preference(preference))
      .ok_or_else(|| {
        PluginError::execution(
          "Invalid IPC payload for ui-language:set: Invalid enum value",
        )
      })?;
    write_preference(&self.file_path, preference);
    self.publish_if_changed(resolve_ui_language(preference, &preferred_system_locales()))
  }
}

#[derive(Clone, Copy)]
enum UiLanguageCapabilityKind {
  GetState,
  Set,
  Refresh,
}

struct UiLanguageCapability {
  runtime: UiLanguageRuntime,
  kind: UiLanguageCapabilityKind,
}

impl CapabilityImplementation for UiLanguageCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        UiLanguageCapabilityKind::GetState => Ok(self.runtime.current_state()),
        UiLanguageCapabilityKind::Set => self.runtime.set(context),
        UiLanguageCapabilityKind::Refresh => self.runtime.refresh(),
      }
    })
  }
}

pub struct UiLanguagePlugin {
  runtime: UiLanguageRuntime,
}

impl UiLanguagePlugin {
  pub fn new(app: AppHandle) -> Self {
    Self {
      runtime: UiLanguageRuntime::new(app),
    }
  }

  pub fn runtime(&self) -> UiLanguageRuntime {
    self.runtime.clone()
  }
}

impl ModusPlugin for UiLanguagePlugin {
  fn manifest(&self) -> PluginManifest {
    PluginManifest {
      id: UI_LANGUAGE_PLUGIN_ID.to_string(),
      name: "Modus UI Language".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "UI language preference persistence, system-locale resolution, and change events"
        .to_string(),
      trust_level: TrustLevel::Core,
      provides: CAPABILITIES
        .iter()
        .map(|capability| modus_plugin_core::CapabilityProvision {
          capability: (*capability).to_string(),
          api_version: "1.0.0".to_string(),
          config: None,
        })
        .collect(),
      requires: PluginRequirements {
        modus: ">=0.2.0".to_string(),
        capabilities: Vec::new(),
        plugins: Vec::new(),
      },
      permissions: PluginPermissions {
        filesystem: Some(modus_plugin_core::FilesystemPermissions {
          read: vec!["$USER_DATA/ui-language.json".to_string()],
          write: vec!["$USER_DATA/ui-language.json".to_string()],
        }),
        ..PluginPermissions::default()
      },
    }
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| {
        let kind = match *capability {
          CAPABILITY_GET_STATE => UiLanguageCapabilityKind::GetState,
          CAPABILITY_SET => UiLanguageCapabilityKind::Set,
          CAPABILITY_REFRESH => UiLanguageCapabilityKind::Refresh,
          _ => unreachable!("unmapped ui language capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(UiLanguageCapability {
            runtime: self.runtime.clone(),
            kind,
          }),
        }
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::{canonical, resolve_ui_language};

  #[test]
  fn first_run_defaults_to_english_even_with_portuguese_os() {
    let state = resolve_ui_language("en", &["pt-BR".to_string()]);
    assert_eq!(state.preference, "en");
    assert_eq!(state.language, "en");
    assert_eq!(state.intl_locale, "en-US");
  }

  #[test]
  fn system_uses_exact_or_language_match_with_os_region() {
    let state = resolve_ui_language("system", &["pt-PT".to_string()]);
    assert_eq!(state.language, "pt-BR");
    assert_eq!(state.intl_locale, "pt-PT");

    let state = resolve_ui_language("system", &["en-GB".to_string()]);
    assert_eq!(state.language, "en");
    assert_eq!(state.intl_locale, "en-GB");
  }

  #[test]
  fn explicit_choice_keeps_matching_os_region() {
    let state = resolve_ui_language("en", &["pt-BR".to_string(), "en-GB".to_string()]);
    assert_eq!(state.language, "en");
    assert_eq!(state.intl_locale, "en-GB");
  }

  #[test]
  fn canonicalizes_common_bcp47_tags() {
    assert_eq!(canonical("pt_br"), Some("pt-BR".to_string()));
    assert_eq!(canonical("EN-us"), Some("en-US".to_string()));
    assert_eq!(canonical("zh-hant-tw"), Some("zh-Hant-TW".to_string()));
    assert_eq!(canonical(""), None);
  }
}
