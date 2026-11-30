use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, WebviewWindow};

pub const WINDOW_CONTROLS_PLUGIN_ID: &str = "@modus/window-controls";
pub const WINDOW_STATE_EVENT: &str = "window:state-event";
pub const CAPABILITY_MINIMIZE: &str = "window.minimize";
pub const CAPABILITY_TOGGLE_MAXIMIZE: &str = "window.toggle-maximize";
pub const CAPABILITY_GET_STATE: &str = "window.get-state";
pub const CAPABILITY_CLOSE: &str = "window.close";

const CAPABILITIES: [&str; 4] = [
  CAPABILITY_MINIMIZE,
  CAPABILITY_TOGGLE_MAXIMIZE,
  CAPABILITY_GET_STATE,
  CAPABILITY_CLOSE,
];

fn window_error(error: impl std::fmt::Display) -> PluginError {
  PluginError::execution(format!("main window operation failed: {error}"))
}

#[derive(Clone)]
pub struct WindowControlsRuntime {
  app: AppHandle,
  window: Arc<Mutex<Option<WebviewWindow>>>,
  last_maximized: Arc<Mutex<bool>>,
}

impl WindowControlsRuntime {
  fn new(app: AppHandle) -> Self {
    Self {
      app,
      window: Arc::new(Mutex::new(None)),
      last_maximized: Arc::new(Mutex::new(false)),
    }
  }

  pub fn attach_window(&self, window: WebviewWindow) {
    if let Ok(maximized) = window.is_maximized()
      && let Ok(mut last) = self.last_maximized.lock()
    {
      *last = maximized;
    }
    if let Ok(mut current) = self.window.lock() {
      *current = Some(window);
    }
  }

  fn window(&self) -> PluginResult<WebviewWindow> {
    self
      .window
      .lock()
      .map_err(|_| PluginError::execution("window controls state lock poisoned"))?
      .clone()
      .ok_or_else(|| PluginError::execution("main window is not available"))
  }

  fn state_value(&self) -> PluginResult<Value> {
    let maximized = self.window()?.is_maximized().map_err(window_error)?;
    Ok(serde_json::json!({ "maximized": maximized }))
  }

  fn emit_state(&self, maximized: bool) {
    if let Ok(mut last) = self.last_maximized.lock() {
      *last = maximized;
    }
    let _ = self
      .app
      .emit(WINDOW_STATE_EVENT, serde_json::json!({ "maximized": maximized }));
  }

  pub fn sync_state_after_native_change(&self) {
    let Ok(window) = self.window() else {
      return;
    };
    let Ok(maximized) = window.is_maximized() else {
      return;
    };
    let changed = self
      .last_maximized
      .lock()
      .map(|last| *last != maximized)
      .unwrap_or(false);
    if changed {
      self.emit_state(maximized);
    }
  }

  fn minimize(&self) -> PluginResult<Value> {
    self.window()?.minimize().map_err(window_error)?;
    Ok(Value::Null)
  }

  fn close(&self) -> PluginResult<Value> {
    self.window()?.close().map_err(window_error)?;
    Ok(Value::Null)
  }

  fn toggle_maximize(&self) -> PluginResult<Value> {
    let window = self.window()?;
    if window.is_maximized().map_err(window_error)? {
      window.unmaximize().map_err(window_error)?;
    } else {
      window.maximize().map_err(window_error)?;
    }
    let maximized = window.is_maximized().map_err(window_error)?;
    self.emit_state(maximized);
    Ok(Value::Null)
  }
}

#[derive(Clone, Copy)]
enum WindowControlsCapabilityKind {
  Minimize,
  ToggleMaximize,
  GetState,
  Close,
}

struct WindowControlsCapability {
  runtime: WindowControlsRuntime,
  kind: WindowControlsCapabilityKind,
}

impl CapabilityImplementation for WindowControlsCapability {
  fn execute<'a>(&'a self, _context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        WindowControlsCapabilityKind::Minimize => self.runtime.minimize(),
        WindowControlsCapabilityKind::ToggleMaximize => self.runtime.toggle_maximize(),
        WindowControlsCapabilityKind::GetState => self.runtime.state_value(),
        WindowControlsCapabilityKind::Close => self.runtime.close(),
      }
    })
  }
}

pub struct WindowControlsPlugin {
  runtime: WindowControlsRuntime,
}

impl WindowControlsPlugin {
  pub fn new(app: AppHandle) -> Self {
    Self {
      runtime: WindowControlsRuntime::new(app),
    }
  }

  pub fn runtime(&self) -> WindowControlsRuntime {
    self.runtime.clone()
  }

  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: WINDOW_CONTROLS_PLUGIN_ID.to_string(),
      name: "Modus Window Controls".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Main-window minimize, maximize toggle, state query, and state events".to_string(),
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
      permissions: PluginPermissions::default(),
    }
  }
}

impl ModusPlugin for WindowControlsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| {
        let kind = match *capability {
          CAPABILITY_MINIMIZE => WindowControlsCapabilityKind::Minimize,
          CAPABILITY_TOGGLE_MAXIMIZE => WindowControlsCapabilityKind::ToggleMaximize,
          CAPABILITY_GET_STATE => WindowControlsCapabilityKind::GetState,
          CAPABILITY_CLOSE => WindowControlsCapabilityKind::Close,
          _ => unreachable!("unmapped window controls capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(WindowControlsCapability {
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

  #[test]
  fn manifest_exposes_window_control_capabilities() {
    let manifest = WindowControlsPlugin::manifest_definition();
    let provided = manifest
      .provides
      .iter()
      .map(|provision| provision.capability.as_str())
      .collect::<Vec<_>>();
    assert_eq!(provided, CAPABILITIES);
  }
}
