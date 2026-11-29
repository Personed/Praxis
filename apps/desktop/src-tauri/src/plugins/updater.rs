use modus_plugin_core::{
    CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider,
    PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::process::Command;
use std::sync::{Arc, Mutex};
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

const CAPABILITIES: [&str; 6] = [
    CAPABILITY_GET_STATE,
    CAPABILITY_CHECK,
    CAPABILITY_INSTALL,
    CAPABILITY_DISMISS,
    CAPABILITY_RESTART,
    CAPABILITY_OPEN_RELEASE,
];

#[derive(Clone)]
struct UpdateRuntime {
    app: AppHandle,
    state: Arc<Mutex<Value>>,
}

impl UpdateRuntime {
    fn new(app: AppHandle) -> Self {
        Self {
            app,
            state: Arc::new(Mutex::new(serde_json::json!({ "status": "idle" }))),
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

    fn dismiss(&self) -> PluginResult<Value> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| modus_plugin_core::PluginError::execution("update state lock poisoned"))?;
        if let Some(version) = state.get("version").cloned() {
            if let Some(object) = state.as_object_mut() {
                object.insert("dismissed".into(), version);
            }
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
