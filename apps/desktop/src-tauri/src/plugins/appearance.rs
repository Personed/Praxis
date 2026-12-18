use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Theme, WebviewWindow, utils::config::Color};

pub const APPEARANCE_PLUGIN_ID: &str = "@modus/appearance";
pub const APPEARANCE_ARGUMENT_PREFIX: &str = "--modus-appearance=";
pub const APPEARANCE_EVENT: &str = "appearance:event";
pub const GLASS_OFF_WINDOW_DELAY_MS: u64 = 120;

pub const CAPABILITY_GET_STATE: &str = "appearance.get-state";
pub const CAPABILITY_SET: &str = "appearance.set";
pub const CAPABILITY_REFRESH: &str = "appearance.refresh";

const CAPABILITIES: [&str; 3] = [CAPABILITY_GET_STATE, CAPABILITY_SET, CAPABILITY_REFRESH];
const APPEARANCE_FILE_NAME: &str = "appearance.json";
const TRANSPARENT: Color = Color(0, 0, 0, 0);
// Match --color-canvas while the native backdrop is being prepared.
const DARK_SOLID: Color = Color(0x1f, 0x1e, 0x1c, 255);
const LIGHT_SOLID: Color = Color(0xf3, 0xf1, 0xec, 255);

fn is_false(value: &bool) -> bool {
  !*value
}

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct AppearancePreferences {
  theme: String,
  transparency: String,
  look: String,
  #[serde(
    rename = "transparencyChosen",
    default,
    skip_serializing_if = "is_false"
  )]
  transparency_chosen: bool,
}

impl Default for AppearancePreferences {
  fn default() -> Self {
    Self {
      theme: "dark".to_string(),
      transparency: "sidebar".to_string(),
      look: "new".to_string(),
      transparency_chosen: false,
    }
  }
}

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct OsAppearance {
  dark: bool,
  #[serde(rename = "reducedTransparency")]
  reduced_transparency: bool,
  #[serde(rename = "highContrast")]
  high_contrast: bool,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct AppearanceState {
  theme: String,
  transparency: String,
  look: String,
  #[serde(rename = "effectiveTheme")]
  effective_theme: String,
  #[serde(rename = "glassMode")]
  glass_mode: String,
  glass: bool,
  material: String,
  #[serde(rename = "blockedBy")]
  blocked_by: Option<String>,
  os: OsAppearance,
}

impl AppearanceState {
  fn to_value(&self) -> Value {
    serde_json::to_value(self).unwrap_or(Value::Null)
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowAppearance {
  chrome: &'static str,
  glass: &'static str,
}

fn valid_theme(value: &str) -> bool {
  matches!(value, "dark" | "light" | "dark-plus" | "system")
}

fn valid_transparency(value: &str) -> bool {
  matches!(value, "full" | "sidebar" | "off")
}

fn migrate_preferences(raw: Value) -> AppearancePreferences {
  let default = AppearancePreferences::default();
  let Some(record) = raw.as_object() else {
    return default;
  };
  let theme = record
    .get("theme")
    .and_then(Value::as_str)
    .filter(|theme| valid_theme(theme))
    .unwrap_or(&default.theme)
    .to_string();
  let transparency_value = match record.get("transparency").and_then(Value::as_str) {
    Some("auto") => Some("sidebar"),
    other => other,
  };
  let transparency = transparency_value
    .filter(|transparency| valid_transparency(transparency))
    .unwrap_or(&default.transparency)
    .to_string();
  // Both the current "new" and the removed legacy "classic" values resolve to the new look.
  let look = "new".to_string();
  let transparency_chosen = record
    .get("transparencyChosen")
    .and_then(Value::as_bool)
    .unwrap_or(false);
  AppearancePreferences {
    theme,
    transparency,
    look,
    transparency_chosen,
  }
}

fn serialize_preferences(preferences: &AppearancePreferences) -> String {
  serde_json::to_string(preferences).unwrap_or_else(|_| "{}".to_string())
}

fn write_preferences(path: &Path, preferences: &AppearancePreferences) {
  let mut tmp_name = path.as_os_str().to_os_string();
  tmp_name.push(".tmp");
  let tmp = PathBuf::from(tmp_name);
  let write_result = (|| -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
      fs::create_dir_all(parent)?;
    }
    fs::write(&tmp, format!("{}\n", serialize_preferences(preferences)))?;
    fs::rename(&tmp, path)
  })();
  if let Err(error) = write_result {
    log::warn!("[modus] Unable to persist appearance preferences: {error}");
  }
}

fn read_preferences(path: &Path) -> AppearancePreferences {
  let Ok(text) = fs::read_to_string(path) else {
    return AppearancePreferences::default();
  };
  let raw = serde_json::from_str::<Value>(&text).unwrap_or(Value::Null);
  let preferences = migrate_preferences(raw);
  if format!("{}\n", serialize_preferences(&preferences)) != text {
    write_preferences(path, &preferences);
  }
  preferences
}

fn effective_transparency(preferences: &AppearancePreferences) -> &str {
  let chosen = preferences.transparency_chosen || preferences.transparency != "sidebar";
  if chosen {
    &preferences.transparency
  } else {
    "full"
  }
}

fn effective_theme(theme: &str, os_dark: bool) -> &str {
  match theme {
    "system" => {
      if os_dark {
        "dark"
      } else {
        "light"
      }
    }
    "dark-plus" => "dark",
    "light" => "light",
    _ => "dark",
  }
}

fn windows_build(system_version: &str) -> Option<u64> {
  let mut parts = system_version.trim().split('.');
  let major = parts.next()?.parse::<u64>().ok()?;
  let minor = parts.next()?.parse::<u64>().ok()?;
  let build = parts.next()?.parse::<u64>().ok()?;
  if major > 10 {
    return Some(9_007_199_254_740_991);
  }
  if major != 10 || minor != 0 {
    return None;
  }
  Some(build)
}

pub fn host_window_appearance() -> WindowAppearance {
  match std::env::consts::OS {
    "macos" => WindowAppearance {
      chrome: "macos",
      glass: "native",
    },
    "windows" => {
      let version = os_info::get().version().to_string();
      let native = windows_build(&version).unwrap_or(0) >= 22_621;
      WindowAppearance {
        chrome: "windows-overlay",
        glass: if native { "native" } else { "solid" },
      }
    }
    _ => WindowAppearance {
      chrome: "system",
      glass: "solid",
    },
  }
}

fn command_output(command: &str, args: &[&str]) -> Option<String> {
  let mut command = Command::new(command);
  command.args(args);
  crate::plugins::hide_console_window(&mut command);
  let output = command.output().ok()?;
  if !output.status.success() {
    return None;
  }
  String::from_utf8(output.stdout).ok()
}

fn probe_system_dark() -> bool {
  match std::env::consts::OS {
    "macos" => command_output("defaults", &["read", "-g", "AppleInterfaceStyle"])
      .map(|output| output.trim_start().starts_with("Dark"))
      .unwrap_or(false),
    "windows" => command_output(
      "reg",
      &[
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        "/v",
        "AppsUseLightTheme",
      ],
    )
    .map(|output| !output.to_ascii_lowercase().contains("0x1"))
    .unwrap_or(false),
    _ => command_output(
      "gsettings",
      &["get", "org.gnome.desktop.interface", "color-scheme"],
    )
    .map(|output| output.contains("prefer-dark"))
    .unwrap_or(false),
  }
}

fn probe_reduced_transparency() -> bool {
  match std::env::consts::OS {
    "macos" => command_output(
      "defaults",
      &["read", "com.apple.universalaccess", "reduceTransparency"],
    )
    .map(|output| output.trim() == "1")
    .unwrap_or(false),
    "windows" => command_output(
      "reg",
      &[
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        "/v",
        "EnableTransparency",
      ],
    )
    .map(|output| output.to_ascii_lowercase().contains("0x0"))
    .unwrap_or(false),
    _ => false,
  }
}

fn probe_high_contrast() -> bool {
  match std::env::consts::OS {
    "macos" => command_output(
      "defaults",
      &["read", "com.apple.universalaccess", "increaseContrast"],
    )
    .map(|output| output.trim() == "1")
    .unwrap_or(false),
    "windows" => command_output(
      "reg",
      &[
        "query",
        "HKCU\\Control Panel\\Accessibility\\HighContrast",
        "/v",
        "Flags",
      ],
    )
    .map(|output| {
      output
        .split_whitespace()
        .last()
        .and_then(|value| u32::from_str_radix(value.trim_start_matches("0x"), 16).ok())
        .map(|flags| flags & 1 != 0)
        .unwrap_or(false)
    })
    .unwrap_or(false),
    _ => command_output(
      "gsettings",
      &["get", "org.gnome.desktop.interface", "gtk-theme"],
    )
    .map(|output| output.to_ascii_lowercase().contains("highcontrast"))
    .unwrap_or(false),
  }
}

fn os_appearance() -> OsAppearance {
  OsAppearance {
    dark: probe_system_dark(),
    reduced_transparency: probe_reduced_transparency(),
    high_contrast: probe_high_contrast(),
  }
}

pub fn resolve_appearance(
  window: WindowAppearance,
  preferences: &AppearancePreferences,
  os: OsAppearance,
) -> AppearanceState {
  let transparency = effective_transparency(preferences).to_string();
  let effective_theme = effective_theme(&preferences.theme, os.dark).to_string();
  let blocked_by = if window.glass != "native" {
    Some("platform")
  } else if os.reduced_transparency {
    Some("os-reduced-transparency")
  } else if os.high_contrast {
    Some("os-high-contrast")
  } else if transparency == "off" {
    Some("user")
  } else {
    None
  };
  let glass = blocked_by.is_none();
  let material = if !glass {
    "none"
  } else if window.chrome == "macos" {
    "vibrancy"
  } else {
    "mica"
  };
  AppearanceState {
    theme: preferences.theme.clone(),
    transparency: transparency.clone(),
    look: "new".to_string(),
    effective_theme,
    glass_mode: if glass {
      transparency
    } else {
      "off".to_string()
    },
    glass,
    material: material.to_string(),
    blocked_by: blocked_by.map(str::to_string),
    os,
  }
}

fn solid_color(state: &AppearanceState) -> Color {
  if state.effective_theme == "light" {
    LIGHT_SOLID
  } else {
    DARK_SOLID
  }
}

fn initial_backdrop(host: WindowAppearance, state: &AppearanceState) -> Color {
  // WebView2 must start opaque until DWM accepts the main-window material.
  if host.chrome == "macos" && host.glass == "native" {
    TRANSPARENT
  } else {
    solid_color(state)
  }
}

struct AppearanceInner {
  preferences: AppearancePreferences,
  host: WindowAppearance,
  state: AppearanceState,
  window: Option<WebviewWindow>,
}

#[derive(Clone)]
pub struct AppearanceRuntime {
  app: AppHandle,
  file_path: PathBuf,
  inner: Arc<Mutex<AppearanceInner>>,
}

impl AppearanceRuntime {
  pub fn new(app: AppHandle) -> Self {
    Self::with_file_path(
      app,
      crate::plugins::ui_language::user_data_dir().join(APPEARANCE_FILE_NAME),
    )
  }

  fn with_file_path(app: AppHandle, file_path: PathBuf) -> Self {
    let preferences = read_preferences(&file_path);
    let host = host_window_appearance();
    let state = resolve_appearance(host, &preferences, os_appearance());
    Self {
      app,
      file_path,
      inner: Arc::new(Mutex::new(AppearanceInner {
        preferences,
        host,
        state,
        window: None,
      })),
    }
  }

  pub fn current_state(&self) -> Value {
    self.inner
      .lock()
      .map(|inner| inner.state.to_value())
      .unwrap_or(Value::Null)
  }

  pub fn renderer_argument(&self) -> String {
    format!(
      "{}{}",
      APPEARANCE_ARGUMENT_PREFIX,
      serde_json::to_string(&self.current_state()).unwrap_or_else(|_| "null".to_string())
    )
  }

  pub fn preferred_theme(&self) -> Option<Theme> {
    self.inner
      .lock()
      .ok()
      .and_then(|inner| match inner.state.theme.as_str() {
        "system" => None,
        "light" => Some(Theme::Light),
        _ => Some(Theme::Dark),
      })
  }

  pub fn initial_window_transparent(&self) -> bool {
    self.inner
      .lock()
      .map(|inner| inner.host.chrome == "macos" && inner.host.glass == "native")
      .unwrap_or(false)
  }

  pub fn initial_background_color(&self) -> Color {
    self.inner
      .lock()
      .map(|inner| initial_backdrop(inner.host, &inner.state))
      .unwrap_or(DARK_SOLID)
  }

  pub fn emit_current(&self) {
    let _ = self.app.emit(APPEARANCE_EVENT, self.current_state());
  }

  pub fn attach_window(&self, window: WebviewWindow) {
    if let Ok(mut inner) = self.inner.lock() {
      inner.window = Some(window);
    }
    self.apply_visuals_now();
  }

  fn visual_snapshot(&self) -> Option<(WebviewWindow, WindowAppearance, AppearanceState)> {
    let inner = self.inner.lock().ok()?;
    let window = inner.window.clone()?;
    Some((window, inner.host, inner.state.clone()))
  }

  fn apply_visuals_now(&self) {
    let Some((window, host, state)) = self.visual_snapshot() else {
      return;
    };
    if !apply_window_visuals(&window, host, &state) {
      self.downgrade_host_to_solid();
    }
  }

  fn schedule_visual_apply(&self) {
    let Some((window, host, state)) = self.visual_snapshot() else {
      return;
    };
    let runtime = self.clone();
    let _ = self.app.run_on_main_thread(move || {
      if !apply_window_visuals(&window, host, &state) {
        runtime.downgrade_host_to_solid();
      }
    });
  }

  fn downgrade_host_to_solid(&self) {
    if let Ok(mut inner) = self.inner.lock() {
      inner.host.glass = "solid";
    }
    let _ = self.refresh();
  }

  fn publish_recomputed(&self) -> PluginResult<Value> {
    let (value, glass_off) = {
      let mut inner = self
        .inner
        .lock()
        .map_err(|_| PluginError::execution("appearance state lock poisoned"))?;
      let next = resolve_appearance(inner.host, &inner.preferences, os_appearance());
      let previous = inner.state.clone();
      if previous == next {
        return Ok(next.to_value());
      }
      inner.state = next;
      (inner.state.to_value(), previous.glass && !inner.state.glass)
    };
    if glass_off {
      // Solid CSS lands first so the window never shows an unpainted frame.
      let _ = self.app.emit(APPEARANCE_EVENT, value.clone());
      let runtime = self.clone();
      std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(GLASS_OFF_WINDOW_DELAY_MS));
        runtime.schedule_visual_apply();
      });
    } else {
      self.schedule_visual_apply();
      let _ = self.app.emit(APPEARANCE_EVENT, value.clone());
    }
    Ok(value)
  }

  pub fn refresh(&self) -> PluginResult<Value> {
    self.publish_recomputed()
  }

  fn set(&self, context: Value) -> PluginResult<Value> {
    let input = parse_appearance_input(context)?;
    let preferences = {
      let mut inner = self
        .inner
        .lock()
        .map_err(|_| PluginError::execution("appearance state lock poisoned"))?;
      let chosen = inner.preferences.transparency_chosen || input.transparency.is_some();
      inner.preferences = AppearancePreferences {
        theme: input
          .theme
          .unwrap_or_else(|| inner.preferences.theme.clone()),
        transparency: input
          .transparency
          .unwrap_or_else(|| inner.preferences.transparency.clone()),
        look: "new".to_string(),
        transparency_chosen: chosen,
      };
      inner.preferences.clone()
    };
    write_preferences(&self.file_path, &preferences);
    self.publish_recomputed()
  }
}

fn apply_window_visuals(
  window: &WebviewWindow,
  host: WindowAppearance,
  state: &AppearanceState,
) -> bool {
  let theme = match state.theme.as_str() {
    "system" => None,
    "light" => Some(Theme::Light),
    _ => Some(Theme::Dark),
  };
  let _ = window.set_theme(theme);

  if host.glass == "native" && host.chrome == "windows-overlay" {
    // The main-window material uses the wallpaper. A transient acrylic
    // backdrop can expose other apps' menus behind our transparent WebView.
    if state.glass
      && window_vibrancy::apply_mica(window, Some(state.effective_theme != "light")).is_ok()
      && window.set_background_color(Some(TRANSPARENT)).is_ok()
    {
      return true;
    }
    // Cover the WebView before removing the backdrop, including on failure.
    let _ = window.set_background_color(Some(solid_color(state)));
    let cleared = window_vibrancy::clear_mica(window).is_ok();
    return !state.glass && cleared;
  }

  let native_result = if host.glass == "native" && host.chrome == "macos" {
    if state.glass {
      // Reapplication must not stack another NSVisualEffectView behind the webview.
      let _ = window_vibrancy::clear_vibrancy(window);
      window_vibrancy::apply_vibrancy(
        window,
        window_vibrancy::NSVisualEffectMaterial::Sidebar,
        None,
        None,
      )
      .map(|_| ())
    } else {
      window_vibrancy::clear_vibrancy(window).map(|_| ())
    }
  } else {
    Ok(())
  };
  if native_result.is_err() {
    return false;
  }
  let color = if state.glass {
    TRANSPARENT
  } else {
    solid_color(state)
  };
  let _ = window.set_background_color(Some(color));
  true
}

#[derive(Default)]
struct AppearanceInput {
  theme: Option<String>,
  transparency: Option<String>,
}

fn invalid_appearance_input() -> PluginError {
  PluginError::execution("Invalid IPC payload for appearance:set: Invalid enum value")
}

fn parse_appearance_input(context: Value) -> PluginResult<AppearanceInput> {
  let object = context.as_object().ok_or_else(invalid_appearance_input)?;
  let input = AppearanceInput {
    theme: match object.get("theme") {
      None => None,
      Some(value) => Some(
        value
          .as_str()
          .filter(|theme| valid_theme(theme))
          .ok_or_else(invalid_appearance_input)?
          .to_string(),
      ),
    },
    transparency: match object.get("transparency") {
      None => None,
      Some(value) => Some(
        value
          .as_str()
          .filter(|transparency| valid_transparency(transparency))
          .ok_or_else(invalid_appearance_input)?
          .to_string(),
      ),
    },
  };
  if object
    .keys()
    .any(|key| !matches!(key.as_str(), "theme" | "transparency" | "look"))
  {
    return Err(invalid_appearance_input());
  }
  if let Some(look) = object.get("look")
    && !matches!(look.as_str(), Some("classic" | "new"))
  {
    return Err(invalid_appearance_input());
  }
  Ok(input)
}

#[derive(Clone, Copy)]
enum AppearanceCapabilityKind {
  GetState,
  Set,
  Refresh,
}

struct AppearanceCapability {
  runtime: AppearanceRuntime,
  kind: AppearanceCapabilityKind,
}

impl CapabilityImplementation for AppearanceCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        AppearanceCapabilityKind::GetState => Ok(self.runtime.current_state()),
        AppearanceCapabilityKind::Set => self.runtime.set(context),
        AppearanceCapabilityKind::Refresh => self.runtime.refresh(),
      }
    })
  }
}

pub struct AppearancePlugin {
  runtime: AppearanceRuntime,
}

impl AppearancePlugin {
  pub fn new(app: AppHandle) -> Self {
    Self {
      runtime: AppearanceRuntime::new(app),
    }
  }

  pub fn runtime(&self) -> AppearanceRuntime {
    self.runtime.clone()
  }
}

impl ModusPlugin for AppearancePlugin {
  fn manifest(&self) -> PluginManifest {
    PluginManifest {
   id: APPEARANCE_PLUGIN_ID.to_string(),
   name: "Modus Appearance".to_string(),
   version: env!("CARGO_PKG_VERSION").to_string(),
   author: "Modus contributors".to_string(),
   description: "Appearance preference persistence, OS appearance resolution, native window material, and change events".to_string(),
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
     read: vec!["$USER_DATA/appearance.json".to_string()],
     write: vec!["$USER_DATA/appearance.json".to_string()],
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
          CAPABILITY_GET_STATE => AppearanceCapabilityKind::GetState,
          CAPABILITY_SET => AppearanceCapabilityKind::Set,
          CAPABILITY_REFRESH => AppearanceCapabilityKind::Refresh,
          _ => unreachable!("unmapped appearance capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(AppearanceCapability {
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
  use super::{
    AppearancePreferences, OsAppearance, WindowAppearance, host_window_appearance,
    migrate_preferences, parse_appearance_input, resolve_appearance, windows_build,
  };
  use serde_json::json;

  fn prefs(theme: &str, transparency: &str, chosen: bool) -> AppearancePreferences {
    AppearancePreferences {
      theme: theme.to_string(),
      transparency: transparency.to_string(),
      look: "new".to_string(),
      transparency_chosen: chosen,
    }
  }

  fn os(dark: bool) -> OsAppearance {
    OsAppearance {
      dark,
      reduced_transparency: false,
      high_contrast: false,
    }
  }

  fn mac_host() -> WindowAppearance {
    WindowAppearance {
      chrome: "macos",
      glass: "native",
    }
  }

  #[test]
  fn default_unchosen_transparency_resolves_to_full_for_new_look() {
    let state = resolve_appearance(mac_host(), &AppearancePreferences::default(), os(true));
    assert_eq!(state.transparency, "full");
    assert_eq!(state.glass_mode, "full");
    assert!(state.glass);
    assert_eq!(state.material, "vibrancy");
  }

  #[test]
  fn windows_uses_a_solid_first_frame_then_mica_for_both_glass_modes() {
    let host = WindowAppearance {
      chrome: "windows-overlay",
      glass: "native",
    };
    for (theme, expected) in [("dark", super::DARK_SOLID), ("light", super::LIGHT_SOLID)] {
      for mode in ["full", "sidebar"] {
        let state = resolve_appearance(host, &prefs(theme, mode, true), os(true));
        assert_eq!(super::initial_backdrop(host, &state), expected);
        assert_eq!(state.material, "mica");
        assert_eq!(state.glass_mode, mode);
      }
    }
    let off = resolve_appearance(host, &prefs("light", "off", true), os(false));
    assert_eq!(off.material, "none");
    let mut contrast = os(true);
    contrast.high_contrast = true;
    let blocked = resolve_appearance(host, &prefs("dark", "full", true), contrast);
    assert_eq!(blocked.material, "none");
    assert_eq!(blocked.glass_mode, "off");
  }

  #[test]
  fn explicit_sidebar_is_preserved() {
    let state = resolve_appearance(mac_host(), &prefs("dark", "sidebar", true), os(true));
    assert_eq!(state.glass_mode, "sidebar");
  }

  #[test]
  fn system_theme_follows_os_and_dark_plus_uses_dark_palette() {
    let system = resolve_appearance(mac_host(), &prefs("system", "off", true), os(false));
    assert_eq!(system.effective_theme, "light");
    let dark_plus = resolve_appearance(mac_host(), &prefs("dark-plus", "off", true), os(false));
    assert_eq!(dark_plus.effective_theme, "dark");
  }

  #[test]
  fn accessibility_and_user_preferences_block_glass_in_priority_order() {
    let mut reduced = os(true);
    reduced.reduced_transparency = true;
    let state = resolve_appearance(mac_host(), &prefs("dark", "full", true), reduced);
    assert_eq!(state.blocked_by.as_deref(), Some("os-reduced-transparency"));
    assert!(!state.glass);

    let state = resolve_appearance(mac_host(), &prefs("dark", "off", true), os(true));
    assert_eq!(state.blocked_by.as_deref(), Some("user"));
  }

  #[test]
  fn migrates_legacy_auto_and_invalid_fields_independently() {
    let migrated = migrate_preferences(json!({"theme":"light","transparency":"auto"}));
    assert_eq!(migrated.theme, "light");
    assert_eq!(migrated.transparency, "sidebar");
    assert_eq!(migrated.look, "new");

    let migrated = migrate_preferences(json!({"theme":"neon","transparency":"full"}));
    assert_eq!(migrated.theme, "dark");
    assert_eq!(migrated.transparency, "full");
  }

  #[test]
  fn parses_strict_patch_input() {
    let input = parse_appearance_input(json!({"transparency":"off"})).unwrap();
    assert_eq!(input.transparency.as_deref(), Some("off"));
    assert!(parse_appearance_input(json!({"transparency":"auto"})).is_err());
    assert!(parse_appearance_input(json!({"theme":"dark","extra":1})).is_err());
    assert!(parse_appearance_input(json!({"look":"new"})).is_ok());
  }

  #[test]
  fn windows_build_matches_electron_gate() {
    assert_eq!(windows_build("10.0.22631"), Some(22_631));
    assert_eq!(windows_build("10.0.19045"), Some(19_045));
    assert_eq!(windows_build("11.0.1"), Some(9_007_199_254_740_991));
    assert_eq!(windows_build("9.1.30000"), None);
  }

  #[test]
  fn host_matches_compile_time_platform() {
    let host = host_window_appearance();
    if std::env::consts::OS == "macos" {
      assert_eq!(host.chrome, "macos");
      assert_eq!(host.glass, "native");
    }
  }
}
