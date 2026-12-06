use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, WebviewWindow};

pub const WINDOW_CONTROLS_PLUGIN_ID: &str = "@modus/window-controls";
pub const WINDOW_STATE_EVENT: &str = "window:state-event";
pub const CAPABILITY_MINIMIZE: &str = "window.minimize";
pub const CAPABILITY_TOGGLE_MAXIMIZE: &str = "window.toggle-maximize";
pub const CAPABILITY_GET_STATE: &str = "window.get-state";
pub const CAPABILITY_CLOSE: &str = "window.close";
pub const CAPABILITY_HIDE: &str = "window.hide";
pub const CAPABILITY_SHOW: &str = "window.show";

const CAPABILITIES: [&str; 6] = [
  CAPABILITY_MINIMIZE,
  CAPABILITY_TOGGLE_MAXIMIZE,
  CAPABILITY_GET_STATE,
  CAPABILITY_CLOSE,
  CAPABILITY_HIDE,
  CAPABILITY_SHOW,
];

fn window_error(error: impl std::fmt::Display) -> PluginError {
  PluginError::execution(format!("main window operation failed: {error}"))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct WindowStateSnapshot {
  maximized: bool,
  minimized: bool,
  visible: bool,
  focused: bool,
}

impl WindowStateSnapshot {
  fn as_json(self) -> Value {
    serde_json::json!({
      "maximized": self.maximized,
      "minimized": self.minimized,
      "visible": self.visible,
      "focused": self.focused,
    })
  }
}

#[derive(Clone)]
pub struct WindowControlsRuntime {
  app: AppHandle,
  window: Arc<Mutex<Option<WebviewWindow>>>,
  last_state: Arc<Mutex<Option<WindowStateSnapshot>>>,
}

impl WindowControlsRuntime {
  fn new(app: AppHandle) -> Self {
    Self {
      app,
      window: Arc::new(Mutex::new(None)),
      last_state: Arc::new(Mutex::new(None)),
    }
  }

  pub fn attach_window(&self, window: WebviewWindow) {
    if let Ok(mut current) = self.window.lock() {
      *current = Some(window);
    }
    self.start_state_monitor();
    self.sync_state_after_native_change();
  }

  fn read_state(&self) -> PluginResult<WindowStateSnapshot> {
    let window = self.window()?;
    Ok(WindowStateSnapshot {
      maximized: window.is_maximized().map_err(window_error)?,
      minimized: window.is_minimized().map_err(window_error)?,
      visible: window.is_visible().map_err(window_error)?,
      focused: window.is_focused().map_err(window_error)?,
    })
  }

  fn start_state_monitor(&self) {
    static MONITOR_STARTED: std::sync::Once = std::sync::Once::new();
    let runtime = self.clone();
    MONITOR_STARTED.call_once(move || {
      std::thread::spawn(move || loop {
        runtime.sync_state_after_native_change();
        std::thread::sleep(Duration::from_millis(200));
      });
    });
  }

  fn window(&self) -> PluginResult<WebviewWindow> {
    self
      .window
      .lock()
      .map_err(|_| PluginError::execution("window controls state lock poisoned"))?
      .clone()
      .ok_or_else(|| PluginError::execution("main window is not available"))
  }

  pub(crate) fn state_value(&self) -> PluginResult<Value> {
    Ok(self.read_state()?.as_json())
  }

  fn emit_state(&self, state: WindowStateSnapshot) {
    if let Ok(mut last) = self.last_state.lock() {
      *last = Some(state);
    }
    let _ = self.app.emit(WINDOW_STATE_EVENT, state.as_json());
  }

  pub fn sync_state_after_native_change(&self) {
    let Ok(state) = self.read_state() else {
      return;
    };
    let changed = self
      .last_state
      .lock()
      .map(|last| *last != Some(state))
      .unwrap_or(false);
    if changed {
      self.emit_state(state);
    }
  }

  pub(crate) fn minimize(&self) -> PluginResult<Value> {
    self.window()?.minimize().map_err(window_error)?;
    self.sync_state_after_native_change();
    Ok(Value::Null)
  }

  pub(crate) fn restore(&self) -> PluginResult<Value> {
    self.window()?.unminimize().map_err(window_error)?;
    self.sync_state_after_native_change();
    Ok(Value::Null)
  }

  pub(crate) fn hide(&self) -> PluginResult<Value> {
    self.window()?.hide().map_err(window_error)?;
    self.sync_state_after_native_change();
    Ok(Value::Null)
  }

  pub(crate) fn show(&self) -> PluginResult<Value> {
    self.window()?.show().map_err(window_error)?;
    self.sync_state_after_native_change();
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
    let mut state = self.read_state()?;
    state.maximized = maximized;
    self.emit_state(state);
    Ok(Value::Null)
  }
}

#[derive(Clone, Copy)]
enum WindowControlsCapabilityKind {
  Minimize,
  ToggleMaximize,
  GetState,
  Close,
  Hide,
  Show,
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
        WindowControlsCapabilityKind::Hide => self.runtime.hide(),
        WindowControlsCapabilityKind::Show => self.runtime.show(),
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
          CAPABILITY_HIDE => WindowControlsCapabilityKind::Hide,
          CAPABILITY_SHOW => WindowControlsCapabilityKind::Show,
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
