//! Core contracts for Modus' Rust plugin architecture.
//!
//! The crate is intentionally independent from Tauri and from the current
//! TypeScript sidecar. Application features implement [`ModusPlugin`], expose
//! capabilities through [`CapabilityRegistry`], and are lifecycle-managed by
//! [`PluginHost`].

mod error;
mod host;
mod registry;
mod types;

pub use error::{PluginError, Result};
pub use host::{LoadedPluginInfo, ModusPlugin, PluginCapabilityProvider, PluginFuture, PluginHost};
pub use registry::CapabilityRegistry;
pub use types::{
    Capability, CapabilityFuture, CapabilityImplementation, CapabilityMetadata,
    CapabilityProvenance, CapabilityProvider, CapabilityProviderDescriptor,
    CapabilityProviderMetadata, CapabilityProvision, CapabilityRequirement, DiscoveredCapability,
    FilesystemPermissions, MemoryPermissions, NetworkPermissions, PluginManifest,
    PluginPermissions, PluginRequirements, PluginStatus, ProviderIdentity, ResourcePermissions,
    ToolPermissions, TrustLevel,
};

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u64::MAX as u128) as u64
}
