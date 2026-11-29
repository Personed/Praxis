use modus_plugin_core::{
    CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider,
    PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;

const RELEASE_PAGE: &str = "https://github.com/Personed/Praxis/releases/latest";
pub const UPDATE_PLUGIN_ID: &str = "@modus/updater";

pub const CAPABILITY_GET_STATE: &str = "update.get-state";
pub const CAPABILITY_CHECK: &str = "update.check";
pub const CAPABILITY_INSTALL: &str = "update.install";
pub const CAPABILITY_DISMISS: &str = "update.dismiss";
pub const CAPABILITY_RESTART: &str = "update.restart";
pub const CAPABILITY_OPEN_RELEASE: &str = "update.open-release";
pub const CAPABILITY_SAVE_UI_STATE: &str = "update.save-ui-state";
pub const CAPABILITY_TAKE_RESTORED_UI_STATE: &str = "update.take-restored-ui-state";

const CAPABILITIES: [&str; 8] = [
    CAPABILITY_GET_STATE,
    CAPABILITY_CHECK,
    CAPABILITY_INSTALL,
    CAPABILITY_DISMISS,
    CAPABILITY_RESTART,
    CAPABILITY_OPEN_RELEASE,
    CAPABILITY_SAVE_UI_STATE,
    CAPABILITY_TAKE_RESTORED_UI_STATE,
];

const MAX_RESTORE_UI_STATE_BYTES: usize = 512 * 1024;
const MAX_RESTORE_SNAPSHOT_FILE_BYTES: usize = MAX_RESTORE_UI_STATE_BYTES + 4 * 1024;
const MAX_RESTORE_DRAFTS: usize = 200;
const MAX_RESTORE_DRAFT_CHARS: usize = 100_000;
const RESTORE_SNAPSHOT_SCHEMA_VERSION: u64 = 1;
const RESTORE_SNAPSHOT_MAX_AGE_MS: i64 = 24 * 60 * 60_000;
const RESTORE_SNAPSHOT_FILE_NAME: &str = "restore-snapshot.json";

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn json_byte_length(value: &Value) -> usize {
    serde_json::to_string(value)
        .map(|json| json.len())
        .unwrap_or(usize::MAX)
}

fn valid_restore_id(value: &str) -> bool {
    !value.is_empty() && value.encode_utf16().count() <= 256
}

fn validate_restore_draft(value: &Value) -> Option<Value> {
    let object = value.as_object()?;
    if object.len() != 2 {
        return None;
    }
    let text = object.get("text")?.as_str()?;
    if text.encode_utf16().count() > MAX_RESTORE_DRAFT_CHARS {
        return None;
    }
    let mode = object.get("mode")?.as_str()?;
    if !matches!(mode, "build" | "plan" | "spec") {
        return None;
    }
    // "spec" is the legacy renderer spelling of the current plan mode.
    let mode = if mode == "spec" { "plan" } else { mode };
    Some(serde_json::json!({ "text": text, "mode": mode }))
}

fn validate_restore_panel(value: &Value, inspector: bool) -> Option<Value> {
    let object = value.as_object()?;
    if object.len() != if inspector { 3 } else { 2 } {
        return None;
    }
    let open = object.get("open")?.as_bool()?;
    let width_value = object.get("width")?;
    let width = width_value.as_f64()?;
    if !width.is_finite() || !(0.0..=4096.0).contains(&width) {
        return None;
    }
    if inspector {
        let tab = object.get("tab")?.as_str()?;
        if !matches!(
            tab,
            "changes" | "plan" | "files" | "subagents" | "browser" | "terminal" | "security"
        ) {
            return None;
        }
        Some(serde_json::json!({ "open": open, "width": width_value, "tab": tab }))
    } else {
        Some(serde_json::json!({ "open": open, "width": width_value }))
    }
}

fn validate_restore_ui_state(value: &Value) -> Option<Value> {
    let object = value.as_object()?;
    const KEYS: [&str; 7] = [
        "activeWorkspaceId",
        "activeSessionId",
        "drafts",
        "hero",
        "sidebar",
        "inspector",
        "settingsOpen",
    ];
    if object.len() != KEYS.len() || object.keys().any(|key| !KEYS.contains(&key.as_str())) {
        return None;
    }
    let active_workspace_id = object.get("activeWorkspaceId")?;
    if !active_workspace_id.is_null()
        && !active_workspace_id.as_str().is_some_and(valid_restore_id)
    {
        return None;
    }
    let active_session_id = object.get("activeSessionId")?;
    if !active_session_id.is_null() && !active_session_id.as_str().is_some_and(valid_restore_id) {
        return None;
    }

    let drafts_value = object.get("drafts")?.as_object()?;
    if drafts_value.len() > MAX_RESTORE_DRAFTS {
        return None;
    }
    let mut drafts = serde_json::Map::new();
    for (id, draft) in drafts_value {
        if !valid_restore_id(id) {
            return None;
        }
        drafts.insert(id.clone(), validate_restore_draft(draft)?);
    }

    let hero = validate_restore_draft(object.get("hero")?)?;
    let sidebar = validate_restore_panel(object.get("sidebar")?, false)?;
    let inspector = validate_restore_panel(object.get("inspector")?, true)?;
    let settings_open = object.get("settingsOpen")?.as_bool()?;

    Some(serde_json::json!({
      "activeWorkspaceId": active_workspace_id,
      "activeSessionId": active_session_id,
      "drafts": Value::Object(drafts),
      "hero": hero,
      "sidebar": sidebar,
      "inspector": inspector,
      "settingsOpen": settings_open,
    }))
}

fn validate_save_ui_state(value: &Value) -> Result<Value, &'static str> {
    if json_byte_length(value) > MAX_RESTORE_UI_STATE_BYTES {
        return Err("UI state too large");
    }
    validate_restore_ui_state(value).ok_or("invalid UI restore state")
}

fn parse_version_component(component: &str) -> Option<u64> {
    if component.is_empty() || (component.len() > 1 && component.starts_with('0')) {
        return None;
    }
    component.parse().ok()
}

fn parse_stable_version(version: &str) -> Option<[u64; 3]> {
    let mut parts = version.split('.');
    let version = [
        parse_version_component(parts.next()?)?,
        parse_version_component(parts.next()?)?,
        parse_version_component(parts.next()?)?,
    ];
    if parts.next().is_some() {
        return None;
    }
    Some(version)
}

fn is_newer_stable_version(candidate: &str, current: &str) -> bool {
    let Some(next) = parse_stable_version(candidate) else {
        return false;
    };
    let Some(now) = parse_stable_version(current) else {
        return false;
    };
    for index in 0..3 {
        if next[index] != now[index] {
            return next[index] > now[index];
        }
    }
    false
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let month_prime = (month + 9) % 12;
    let day_of_year = (153 * month_prime + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
    let day_of_era = days - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = month_prime + if month_prime < 10 { 3 } else { -9 };
    if month <= 2 {
        year += 1;
    }
    (year, month, day)
}

fn parse_fixed_i64(text: &str) -> Option<i64> {
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

/// Parses the ISO shape written by JavaScript's `Date#toISOString()`:
/// `YYYY-MM-DDTHH:MM:SS.sssZ`.
fn parse_iso8601_millis(value: &str) -> Option<i64> {
    if value.len() != 24 {
        return None;
    }
    let year = parse_fixed_i64(value.get(0..4)?)?;
    let month = parse_fixed_i64(value.get(5..7)?)?;
    let day = parse_fixed_i64(value.get(8..10)?)?;
    let hour = parse_fixed_i64(value.get(11..13)?)?;
    let minute = parse_fixed_i64(value.get(14..16)?)?;
    let second = parse_fixed_i64(value.get(17..19)?)?;
    let millis = parse_fixed_i64(value.get(20..23)?)?;
    if value.get(4..5) != Some("-")
        || value.get(7..8) != Some("-")
        || value.get(10..11) != Some("T")
        || value.get(13..14) != Some(":")
        || value.get(16..17) != Some(":")
        || value.get(19..20) != Some(".")
        || value.get(23..24) != Some("Z")
        || !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    let days = days_from_civil(year, month, day);
    Some((((days * 24 + hour) * 60 + minute) * 60 + second) * 1_000 + millis)
}

fn format_iso8601_millis(timestamp: i64) -> String {
    let days = timestamp.div_euclid(86_400_000);
    let day_ms = timestamp.rem_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    let hour = day_ms / 3_600_000;
    let minute = day_ms % 3_600_000 / 60_000;
    let second = day_ms % 60_000 / 1_000;
    let millis = day_ms % 1_000;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn restore_snapshot_path(work_dir: &Path) -> PathBuf {
    work_dir.join(RESTORE_SNAPSHOT_FILE_NAME)
}

fn take_restore_snapshot(work_dir: &Path, current_version: &str, now: i64) -> Option<Value> {
    let path = restore_snapshot_path(work_dir);
    let raw = fs::read_to_string(&path).ok()?;
    if let Err(error) = fs::remove_file(&path) {
        log::info!("[modus-updater] could not remove {}: {error}", path.display());
    }
    if raw.len() > MAX_RESTORE_SNAPSHOT_FILE_BYTES {
        log::debug!("[modus-updater] discarding UI restore snapshot: too large");
        return None;
    }
    let parsed = serde_json::from_str::<Value>(&raw).ok()?;
    let object = parsed.as_object()?;
    if object.get("schemaVersion")?.as_u64()? != RESTORE_SNAPSHOT_SCHEMA_VERSION {
        log::debug!("[modus-updater] discarding UI restore snapshot: unknown schema");
        return None;
    }
    let from_version = object.get("fromVersion")?.as_str()?;
    if !is_newer_stable_version(current_version, from_version) {
        log::debug!("[modus-updater] discarding UI restore snapshot: not an upgrade");
        return None;
    }
    let created_at = parse_iso8601_millis(object.get("createdAt")?.as_str()?)?;
    let age = now - created_at;
    if !(0..RESTORE_SNAPSHOT_MAX_AGE_MS).contains(&age) {
        log::debug!("[modus-updater] discarding UI restore snapshot: stale");
        return None;
    }
    validate_save_ui_state(object.get("state")?).ok()
}

fn has_pending_downloaded_update(state: &Value) -> bool {
    match state.get("status").and_then(Value::as_str) {
        Some("ready" | "waiting-for-agents" | "installing") => true,
        Some("failed") => state
            .get("appliesOnQuit")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        _ => false,
    }
}

#[derive(Clone)]
pub struct UpdateRuntime {
    app: AppHandle,
    state: Arc<Mutex<Value>>,
    work_dir: PathBuf,
    current_version: String,
    latest_ui_state: Arc<Mutex<Option<Value>>>,
    restored_ui_state: Arc<Mutex<Option<Value>>>,
}

impl UpdateRuntime {
    fn new(app: AppHandle) -> Self {
        let work_dir = crate::plugins::ui_language::user_data_dir().join("updater");
        let current_version = app.package_info().version.to_string();
        let restored_ui_state = take_restore_snapshot(&work_dir, &current_version, now_ms());
        Self {
            app,
            state: Arc::new(Mutex::new(serde_json::json!({ "status": "idle" }))),
            work_dir,
            current_version,
            latest_ui_state: Arc::new(Mutex::new(None)),
            restored_ui_state: Arc::new(Mutex::new(restored_ui_state)),
        }
    }

    fn emit_state(&self, state: Value) {
        if let Ok(mut current) = self.state.lock() {
            *current = state.clone();
        }
        let _ = self.app.emit("update:state-event", state);
    }

    fn current_state(&self) -> Value {
        self.state.lock().map(|state| state.clone()).unwrap_or_else(
            |_| serde_json::json!({ "status": "failed", "error": "update state lock poisoned" }),
        )
    }

    async fn check(&self) -> PluginResult<Value> {
        self.emit_state(serde_json::json!({ "status": "checking" }));
        let state = match self.app.updater() {
            Ok(updater) => match updater.check().await {
                Ok(Some(update)) => {
                    let dismissed = self
                        .state
                        .lock()
                        .ok()
                        .and_then(|state| state.get("dismissed").cloned())
                        .and_then(|value| value.as_str().map(str::to_owned));
                    if dismissed.as_deref() == Some(update.version.as_str()) {
                        serde_json::json!({ "status": "idle" })
                    } else {
                        serde_json::json!({
                          "status": "available",
                          "version": update.version,
                          "action": "install",
                        })
                    }
                }
                Ok(None) => serde_json::json!({ "status": "idle" }),
                Err(error) => serde_json::json!({
                  "status": "failed",
                  "version": "",
                  "retryable": true,
                  "action": "install",
                  "error": error.to_string(),
                }),
            },
            Err(error) => serde_json::json!({
              "status": "failed",
              "version": "",
              "retryable": false,
              "action": "download-page",
              "error": error.to_string(),
            }),
        };
        self.emit_state(state.clone());
        Ok(state)
    }

    async fn install(&self) -> PluginResult<Value> {
        let updater = self
            .app
            .updater()
            .map_err(|error| modus_plugin_core::PluginError::execution(error.to_string()))?;
        let update = updater
            .check()
            .await
            .map_err(|error| modus_plugin_core::PluginError::execution(error.to_string()))?
            .ok_or_else(|| modus_plugin_core::PluginError::execution("no update available"))?;
        let version = update.version.clone();
        let runtime = self.clone();
        let completion_runtime = self.clone();
        let completion_version = update.version.clone();
        update
            .download_and_install(
                move |chunk, total| {
                    let percent = total
                        .filter(|total| *total > 0)
                        .map(|total| (chunk as f64 / total as f64) * 100.0)
                        .unwrap_or(0.0);
                    runtime.emit_state(serde_json::json!({
                      "status": "downloading",
                      "version": version,
                      "percent": percent,
                    }));
                },
                move || {
                    completion_runtime.emit_state(serde_json::json!({
                      "status": "ready",
                      "version": completion_version,
                    }));
                },
            )
            .await
            .map_err(|error| {
                self.emit_state(serde_json::json!({
                  "status": "failed",
                  "version": update.version,
                  "retryable": true,
                  "action": "install",
                  "error": error.to_string(),
                }));
                modus_plugin_core::PluginError::execution(error.to_string())
            })?;
        Ok(Value::Null)
    }

    fn save_ui_state(&self, context: Value) -> PluginResult<Value> {
        match validate_save_ui_state(&context) {
            Ok(state) => {
                if let Ok(mut latest) = self.latest_ui_state.lock() {
                    *latest = Some(state);
                }
                Ok(Value::Null)
            }
            Err(error) => {
                // A malformed push must not leave an older state eligible for restore.
                if let Ok(mut latest) = self.latest_ui_state.lock() {
                    *latest = None;
                }
                Err(modus_plugin_core::PluginError::execution(format!(
                    "Invalid IPC payload for update:save-ui-state: {error}"
                )))
            }
        }
    }

    fn take_restored_ui_state(&self) -> PluginResult<Value> {
        let state = self
            .restored_ui_state
            .lock()
            .map_err(|_| modus_plugin_core::PluginError::execution("update restore state lock poisoned"))?
            .take();
        Ok(state.unwrap_or(Value::Null))
    }

    pub fn write_restore_snapshot_on_quit(&self) -> bool {
        let latest = self
            .latest_ui_state
            .lock()
            .ok()
            .and_then(|latest| latest.clone());
        let Some(state) = latest else {
            return false;
        };
        if !has_pending_downloaded_update(&self.current_state()) {
            return false;
        }
        let file = serde_json::json!({
          "schemaVersion": RESTORE_SNAPSHOT_SCHEMA_VERSION,
          "fromVersion": self.current_version,
          "createdAt": format_iso8601_millis(now_ms()),
          "state": state,
        });
        let path = restore_snapshot_path(&self.work_dir);
        let temp = path.with_extension("json.tmp");
        let write_result = (|| -> std::io::Result<()> {
            fs::create_dir_all(&self.work_dir)?;
            let mut options = fs::OpenOptions::new();
            options.write(true).create(true).truncate(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            {
                use std::io::Write;
                let mut output = options.open(&temp)?;
                output.write_all(serde_json::to_string(&file).unwrap_or_default().as_bytes())?;
            }
            fs::rename(&temp, &path)
        })();
        match write_result {
            Ok(()) => true,
            Err(error) => {
                log::warn!("[modus-updater] could not save the UI state for the restart: {error}");
                let _ = fs::remove_file(&temp);
                false
            }
        }
    }

    fn dismiss(&self) -> PluginResult<Value> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| modus_plugin_core::PluginError::execution("update state lock poisoned"))?;
        if let Some(version) = state.get("version").cloned()
            && let Some(object) = state.as_object_mut()
        {
            object.insert("dismissed".into(), version);
        }
        let dismissed = state.get("dismissed").cloned().unwrap_or(Value::Null);
        *state = serde_json::json!({ "status": "idle", "dismissed": dismissed });
        Ok(Value::Null)
    }

    fn restart(&self) -> PluginResult<Value> {
        self.app.restart();
    }

    fn open_release(&self) -> PluginResult<Value> {
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else if cfg!(target_os = "windows") {
            "explorer"
        } else {
            "xdg-open"
        };
        let _ = Command::new(opener).arg(RELEASE_PAGE).spawn();
        Ok(Value::Null)
    }
}

#[derive(Clone, Copy)]
enum UpdateCapabilityKind {
    GetState,
    Check,
    Install,
    Dismiss,
    Restart,
    OpenRelease,
    SaveUiState,
    TakeRestoredUiState,
}

struct UpdateCapability {
    runtime: UpdateRuntime,
    kind: UpdateCapabilityKind,
}

impl CapabilityImplementation for UpdateCapability {
    fn execute<'a>(&'a self, _context: Value) -> CapabilityFuture<'a> {
        Box::pin(async move {
            match self.kind {
                UpdateCapabilityKind::GetState => Ok(self.runtime.current_state()),
                UpdateCapabilityKind::Check => self.runtime.check().await,
                UpdateCapabilityKind::Install => self.runtime.install().await,
                UpdateCapabilityKind::Dismiss => self.runtime.dismiss(),
                UpdateCapabilityKind::Restart => self.runtime.restart(),
                UpdateCapabilityKind::OpenRelease => self.runtime.open_release(),
                UpdateCapabilityKind::SaveUiState => self.runtime.save_ui_state(_context),
                UpdateCapabilityKind::TakeRestoredUiState => self.runtime.take_restored_ui_state(),
            }
        })
    }
}

/// Built-in application updater feature.
///
/// This is the first production feature moved behind the Rust plugin host:
/// Tauri commands stay wire-compatible, but the behavior is now dispatched as
/// modular capabilities instead of living directly in the shell entrypoint.
pub struct UpdaterPlugin {
    runtime: UpdateRuntime,
}

impl UpdaterPlugin {
    pub fn new(app: AppHandle) -> Self {
        Self {
            runtime: UpdateRuntime::new(app),
        }
    }

    pub fn runtime(&self) -> UpdateRuntime {
        self.runtime.clone()
    }
}

impl ModusPlugin for UpdaterPlugin {
    fn manifest(&self) -> PluginManifest {
        PluginManifest {
            id: UPDATE_PLUGIN_ID.to_string(),
            name: "Modus Updater".to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            author: "Modus contributors".to_string(),
            description: "Application update check, download, install, restart, and release-page capabilities"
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
                    read: vec!["$USER_DATA/updater/restore-snapshot.json".to_string()],
                    write: vec!["$USER_DATA/updater/restore-snapshot.json".to_string()],
                }),
                network: Some(modus_plugin_core::NetworkPermissions {
                    domains: vec![
                        "github.com".to_string(),
                        "objects.githubusercontent.com".to_string(),
                    ],
                    ports: vec![443],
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
                    CAPABILITY_GET_STATE => UpdateCapabilityKind::GetState,
                    CAPABILITY_CHECK => UpdateCapabilityKind::Check,
                    CAPABILITY_INSTALL => UpdateCapabilityKind::Install,
                    CAPABILITY_DISMISS => UpdateCapabilityKind::Dismiss,
                    CAPABILITY_RESTART => UpdateCapabilityKind::Restart,
                    CAPABILITY_OPEN_RELEASE => UpdateCapabilityKind::OpenRelease,
                    CAPABILITY_SAVE_UI_STATE => UpdateCapabilityKind::SaveUiState,
                    CAPABILITY_TAKE_RESTORED_UI_STATE => UpdateCapabilityKind::TakeRestoredUiState,
                    _ => unreachable!("unmapped updater capability"),
                };
                PluginCapabilityProvider {
                    capability_id: (*capability).to_string(),
                    capability_api_version: "1.0.0".to_string(),
                    implementation: Arc::new(UpdateCapability {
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
  use super::*;
  use std::fs;

  fn valid_state() -> Value {
    serde_json::json!({
      "activeWorkspaceId": "ws-1",
      "activeSessionId": "s-1",
      "drafts": {
        "s-1": { "text": "half-written prompt", "mode": "plan" }
      },
      "hero": { "text": "", "mode": "build" },
      "sidebar": { "open": true, "width": 300 },
      "inspector": { "open": false, "width": 384, "tab": "changes" },
      "settingsOpen": false
    })
  }

  #[test]
  fn accepts_valid_state_and_normalizes_legacy_spec_mode() {
    let mut state = valid_state();
    state["hero"]["mode"] = Value::String("spec".into());
    let normalized = validate_save_ui_state(&state).expect("valid state");
    assert_eq!(normalized["hero"]["mode"], "plan");
    assert_eq!(normalized["drafts"]["s-1"]["text"], "half-written prompt");
  }

  #[test]
  fn rejects_strict_shape_numeric_and_size_violations() {
    let extra = {
      let mut state = valid_state();
      state["extra"] = Value::Bool(true);
      state
    };
    assert!(validate_save_ui_state(&extra).is_err());

    let bad_tab = {
      let mut state = valid_state();
      state["inspector"]["tab"] = Value::String("unknown".into());
      state
    };
    assert!(validate_save_ui_state(&bad_tab).is_err());

    let negative_width = {
      let mut state = valid_state();
      state["sidebar"]["width"] = serde_json::json!(-1);
      state
    };
    assert!(validate_save_ui_state(&negative_width).is_err());

    let too_many_drafts = {
      let mut state = valid_state();
      let drafts = (0..=MAX_RESTORE_DRAFTS)
        .map(|index| {
          (
            format!("s-{index}"),
            serde_json::json!({ "text": "a", "mode": "build" }),
          )
        })
        .collect::<serde_json::Map<_, _>>();
      state["drafts"] = Value::Object(drafts);
      state
    };
    assert!(validate_save_ui_state(&too_many_drafts).is_err());
  }

  #[test]
  fn byte_cap_counts_utf8_bytes() {
    let mut state = valid_state();
    let drafts = (0..10)
      .map(|index| {
        (
          format!("s-{index}"),
          serde_json::json!({ "text": "é".repeat(60_000), "mode": "build" }),
        )
      })
      .collect::<serde_json::Map<_, _>>();
    state["drafts"] = Value::Object(drafts);
    assert_eq!(validate_save_ui_state(&state).unwrap_err(), "UI state too large");
  }

  #[test]
  fn stable_version_comparison_is_strict_and_never_downgrades() {
    assert!(is_newer_stable_version("1.3.0", "1.2.9"));
    assert!(is_newer_stable_version("2.0.0", "1.99.99"));
    assert!(!is_newer_stable_version("1.2.0", "1.2.0"));
    assert!(!is_newer_stable_version("1.2.0", "1.2.1"));
    assert!(!is_newer_stable_version("1.2.0-beta", "1.2.0"));
    assert!(!is_newer_stable_version("1.02.0", "1.2.0"));
  }

  #[test]
  fn iso_timestamp_round_trips() {
    for timestamp in [0, 1_704_067_200_123, -62_135_596_800_000] {
      let formatted = format_iso8601_millis(timestamp);
      assert_eq!(parse_iso8601_millis(&formatted), Some(timestamp));
    }
    assert_eq!(
      parse_iso8601_millis("2024-01-01T00:00:00.123Z"),
      Some(1_704_067_200_123)
    );
  }

  fn temp_work_dir(name: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!(
      "modus-updater-test-{name}-{}-{}",
      std::process::id(),
      now_ms()
    ));
    fs::create_dir_all(&path).unwrap();
    path
  }

  fn write_snapshot(path: &Path, state: Value, from_version: &str, created_at: &str) {
    fs::write(
      restore_snapshot_path(path),
      serde_json::to_string(&serde_json::json!({
        "schemaVersion": 1,
        "fromVersion": from_version,
        "createdAt": created_at,
        "state": state,
      }))
      .unwrap(),
    )
    .unwrap();
  }

  #[test]
  fn restore_snapshot_is_read_once_deleted_and_returned_for_upgrades() {
    let dir = temp_work_dir("upgrade");
    write_snapshot(&dir, valid_state(), "1.2.0", "2024-01-01T00:00:00.000Z");
    let now = parse_iso8601_millis("2024-01-01T01:00:00.000Z").unwrap();
    let state = take_restore_snapshot(&dir, "1.3.0", now).expect("snapshot applies");
    assert_eq!(state["activeWorkspaceId"], "ws-1");
    assert!(!restore_snapshot_path(&dir).exists());
    assert!(take_restore_snapshot(&dir, "1.3.0", now).is_none());
    let _ = fs::remove_dir_all(&dir);
  }

  #[test]
  fn restore_snapshot_is_discarded_for_downgrade_stale_or_invalid_state() {
    for (name, from_version, created_at, mutate_state) in [
      ("downgrade", "1.3.0", "2024-01-01T00:00:00.000Z", false),
      ("stale", "1.2.0", "2023-12-30T00:00:00.000Z", false),
      ("invalid", "1.2.0", "2024-01-01T00:00:00.000Z", true),
    ] {
      let dir = temp_work_dir(name);
      let state = if mutate_state {
        let mut state = valid_state();
        state["settingsOpen"] = Value::String("yes".into());
        state
      } else {
        valid_state()
      };
      write_snapshot(&dir, state, from_version, created_at);
      let now = parse_iso8601_millis("2024-01-01T01:00:00.000Z").unwrap();
      assert!(take_restore_snapshot(&dir, "1.3.0", now).is_none(), "{name}");
      assert!(!restore_snapshot_path(&dir).exists());
      let _ = fs::remove_dir_all(&dir);
    }
  }

  #[test]
  fn pending_update_detection_matches_restore_contract() {
    assert!(has_pending_downloaded_update(&serde_json::json!({ "status": "ready" })));
    assert!(has_pending_downloaded_update(
      &serde_json::json!({ "status": "waiting-for-agents" })
    ));
    assert!(has_pending_downloaded_update(&serde_json::json!({ "status": "installing" })));
    assert!(has_pending_downloaded_update(
      &serde_json::json!({ "status": "failed", "appliesOnQuit": true })
    ));
    assert!(!has_pending_downloaded_update(
      &serde_json::json!({ "status": "failed", "appliesOnQuit": false })
    ));
    assert!(!has_pending_downloaded_update(&serde_json::json!({ "status": "idle" })));
  }
}
