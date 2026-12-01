use modus_plugin_core::{
    CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider,
    PluginManifest, PluginPermissions, PluginRequirements, TrustLevel,
};
use serde_json::Value;
use std::sync::Arc;

pub const TERMINAL_PLUGIN_ID: &str = "@modus/terminal";
pub const CAPABILITY_CREATE: &str = "terminal.create";
pub const CAPABILITY_WRITE: &str = "terminal.write";
pub const CAPABILITY_RESIZE: &str = "terminal.resize";
pub const CAPABILITY_KILL: &str = "terminal.kill";
pub const CAPABILITY_REMOVE: &str = "terminal.remove";
pub const CAPABILITY_LIST: &str = "terminal.list";

const CAPABILITIES: [&str; 6] = [
    CAPABILITY_CREATE,
    CAPABILITY_WRITE,
    CAPABILITY_RESIZE,
    CAPABILITY_KILL,
    CAPABILITY_REMOVE,
    CAPABILITY_LIST,
];

const CREATE_CHANNEL: &str = "terminal:create";
const WRITE_CHANNEL: &str = "terminal:write";
const RESIZE_CHANNEL: &str = "terminal:resize";
const KILL_CHANNEL: &str = "terminal:kill";
const REMOVE_CHANNEL: &str = "terminal:remove";
const LIST_CHANNEL: &str = "terminal:list";

struct SidecarTerminalCapability {
    channel: &'static str,
    forwards_input: bool,
}

impl CapabilityImplementation for SidecarTerminalCapability {
    fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
        Box::pin(async move {
            let channel = self.channel;
            let forwards_input = self.forwards_input;
            crate::plugins::sidecar_rpc::run_blocking(move || {
                crate::plugins::sidecar_rpc::invoke(
                    channel,
                    if forwards_input {
                        vec![context]
                    } else {
                        Vec::new()
                    },
                )
            })
            .await
        })
    }
}

fn sidecar_capability(
    channel: &'static str,
    forwards_input: bool,
) -> Arc<SidecarTerminalCapability> {
    Arc::new(SidecarTerminalCapability {
        channel,
        forwards_input,
    })
}

pub struct TerminalPlugin;

impl ModusPlugin for TerminalPlugin {
    fn manifest(&self) -> PluginManifest {
        PluginManifest {
            id: TERMINAL_PLUGIN_ID.to_string(),
            name: "Modus terminal".to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            author: "Modus contributors".to_string(),
            description: "Terminal IPC boundary and live terminal registry".to_string(),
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

    fn providers(&self) -> Vec<PluginCapabilityProvider> {
        [
            (CAPABILITY_CREATE, sidecar_capability(CREATE_CHANNEL, true)),
            (CAPABILITY_WRITE, sidecar_capability(WRITE_CHANNEL, true)),
            (CAPABILITY_RESIZE, sidecar_capability(RESIZE_CHANNEL, true)),
            (CAPABILITY_KILL, sidecar_capability(KILL_CHANNEL, true)),
            (CAPABILITY_REMOVE, sidecar_capability(REMOVE_CHANNEL, true)),
            (CAPABILITY_LIST, sidecar_capability(LIST_CHANNEL, false)),
        ]
        .into_iter()
        .map(|(capability, implementation)| PluginCapabilityProvider {
            capability_id: capability.to_string(),
            capability_api_version: "1.0.0".to_string(),
            implementation,
        })
        .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_exposes_terminal_ipc_capabilities() {
        let manifest = TerminalPlugin.manifest();
        assert_eq!(manifest.id, TERMINAL_PLUGIN_ID);
        let provided: Vec<&str> = manifest
            .provides
            .iter()
            .map(|provision| provision.capability.as_str())
            .collect();
        assert_eq!(provided, CAPABILITIES);
        assert_eq!(TerminalPlugin.providers().len(), CAPABILITIES.len());
    }
}
