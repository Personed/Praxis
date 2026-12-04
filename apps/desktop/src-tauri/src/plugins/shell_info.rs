use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginManifest,
  PluginPermissions, PluginRequirements, TrustLevel,
};
use serde_json::Value;
use std::sync::Arc;
use tauri::AppHandle;

pub const SHELL_INFO_PLUGIN_ID: &str = "@modus/shell-info";
pub const CAPABILITY_APP_VERSION: &str = "app.get-version";
pub const CAPABILITY_SECURITY_STATE: &str = "app.get-security-state";

const CAPABILITIES: [&str; 2] = [CAPABILITY_APP_VERSION, CAPABILITY_SECURITY_STATE];

#[derive(Clone, Copy)]
enum ShellInfoCapabilityKind {
  AppVersion,
  SecurityState,
}

struct ShellInfoCapability {
  app: AppHandle,
  kind: ShellInfoCapabilityKind,
}

impl CapabilityImplementation for ShellInfoCapability {
  fn execute<'a>(&'a self, _context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        ShellInfoCapabilityKind::AppVersion => Ok(Value::String(
          self.app.package_info().version.to_string(),
        )),
        ShellInfoCapabilityKind::SecurityState => {
          let mut state = serde_json::json!({
            "contextIsolation": true,
            "nodeIntegration": false,
            "sandbox": true,
            "senderValidation": true,
          });
          #[cfg(target_os = "linux")]
          if let Some(object) = state.as_object_mut() {
            object.insert(
              "linuxPluginBootProbe".into(),
              crate::plugins::plugin_boot_probe::security_summary(),
            );
          }
          Ok(state)
        }
      }
    })
  }
}

pub struct ShellInfoPlugin {
  app: AppHandle,
}

impl ShellInfoPlugin {
  pub fn new(app: AppHandle) -> Self {
    Self { app }
  }
}

impl ShellInfoPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: SHELL_INFO_PLUGIN_ID.to_string(),
      name: "Modus Shell Info".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Application version and renderer security posture capabilities".to_string(),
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

impl ModusPlugin for ShellInfoPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| {
        let kind = match *capability {
          CAPABILITY_APP_VERSION => ShellInfoCapabilityKind::AppVersion,
          CAPABILITY_SECURITY_STATE => ShellInfoCapabilityKind::SecurityState,
          _ => unreachable!("unmapped shell info capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(ShellInfoCapability {
            app: self.app.clone(),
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
  fn manifest_exposes_shell_info_capabilities() {
    let manifest = ShellInfoPlugin::manifest_definition();
    let provided = manifest
      .provides
      .iter()
      .map(|provision| provision.capability.as_str())
      .collect::<Vec<_>>();
    assert_eq!(provided, CAPABILITIES);
  }
}
