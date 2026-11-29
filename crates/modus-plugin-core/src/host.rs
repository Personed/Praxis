use crate::types::{
    Capability, CapabilityMetadata, CapabilityProvider, CapabilityProviderMetadata, PluginManifest,
    PluginStatus, TrustLevel,
};
use crate::{CapabilityRegistry, PluginError, Result, now_ms};
use semver::{Version, VersionReq};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, RwLock, RwLockReadGuard, RwLockWriteGuard};

use crate::types::CapabilityImplementation;

pub type PluginFuture<'a> = Pin<Box<dyn Future<Output = Result<()>> + Send + 'a>>;

/// A feature of the application. In the target architecture every service,
/// workflow, tool integration, and UI contribution is represented by this
/// contract, regardless of whether it is built in or externally distributed.
pub trait ModusPlugin: Send + Sync {
    fn manifest(&self) -> PluginManifest;
    fn providers(&self) -> Vec<PluginCapabilityProvider>;

    fn on_load<'a>(&'a self) -> PluginFuture<'a> {
        Box::pin(async { Ok(()) })
    }

    fn on_unload<'a>(&'a self) -> PluginFuture<'a> {
        Box::pin(async { Ok(()) })
    }

    fn on_enable<'a>(&'a self) -> PluginFuture<'a> {
        Box::pin(async { Ok(()) })
    }

    fn on_disable<'a>(&'a self) -> PluginFuture<'a> {
        Box::pin(async { Ok(()) })
    }
}

#[derive(Clone)]
pub struct PluginCapabilityProvider {
    pub capability_id: String,
    pub capability_api_version: String,
    pub implementation: Arc<dyn CapabilityImplementation>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LoadedPluginInfo {
    pub manifest: PluginManifest,
    pub status: PluginStatus,
    pub loaded_at_ms: u64,
    pub error: Option<String>,
}

struct LoadedPlugin {
    plugin: Arc<dyn ModusPlugin>,
    manifest: PluginManifest,
    status: PluginStatus,
    loaded_at_ms: u64,
    error: Option<String>,
}

impl LoadedPlugin {
    fn info(&self) -> LoadedPluginInfo {
        LoadedPluginInfo {
            manifest: self.manifest.clone(),
            status: self.status,
            loaded_at_ms: self.loaded_at_ms,
            error: self.error.clone(),
        }
    }
}

#[derive(Default)]
struct HostState {
    plugins: HashMap<String, LoadedPlugin>,
    loading_plugin_ids: HashSet<String>,
    lifecycle_operations: HashMap<String, &'static str>,
}

/// Lifecycle owner for built-in and external Rust plugins.
pub struct PluginHost {
    registry: CapabilityRegistry,
    state: RwLock<HostState>,
}

impl Default for PluginHost {
    fn default() -> Self {
        Self::new(CapabilityRegistry::new())
    }
}

impl PluginHost {
    pub fn new(registry: CapabilityRegistry) -> Self {
        Self {
            registry,
            state: RwLock::new(HostState::default()),
        }
    }

    pub fn registry(&self) -> &CapabilityRegistry {
        &self.registry
    }

    fn read_state(&self) -> Result<RwLockReadGuard<'_, HostState>> {
        self.state.read().map_err(|_| PluginError::PoisonedState)
    }

    fn write_state(&self) -> Result<RwLockWriteGuard<'_, HostState>> {
        self.state.write().map_err(|_| PluginError::PoisonedState)
    }

    fn validate_manifest(manifest: &PluginManifest) -> Result<()> {
        if manifest.id.trim().is_empty() {
            return Err(PluginError::validation(
                "plugin manifest requires a non-empty id",
            ));
        }
        if manifest.name.trim().is_empty() {
            return Err(PluginError::validation(format!(
                "plugin \"{}\" requires a non-empty name",
                manifest.id
            )));
        }
        if normalize_version(&manifest.version).is_none() {
            return Err(PluginError::validation(format!(
                "plugin \"{}\" uses invalid semantic version \"{}\"",
                manifest.id, manifest.version
            )));
        }
        if manifest.provides.is_empty() {
            return Err(PluginError::validation(format!(
                "plugin \"{}\" must provide at least one capability",
                manifest.id
            )));
        }
        VersionReq::parse(&manifest.requires.modus).map_err(|_| {
            PluginError::validation(format!(
                "plugin \"{}\" uses invalid Modus version constraint \"{}\"",
                manifest.id, manifest.requires.modus
            ))
        })?;

        let mut seen = HashSet::new();
        for provision in &manifest.provides {
            if provision.capability.trim().is_empty() {
                return Err(PluginError::validation(format!(
                    "plugin \"{}\" contains a provision without a capability id",
                    manifest.id
                )));
            }
            if !seen.insert(provision.capability.clone()) {
                return Err(PluginError::validation(format!(
                    "plugin \"{}\" provides capability \"{}\" more than once",
                    manifest.id, provision.capability
                )));
            }
            if normalize_version(&provision.api_version).is_none() {
                return Err(PluginError::validation(format!(
                    "plugin \"{}\" uses invalid API version \"{}\" for \"{}\"",
                    manifest.id, provision.api_version, provision.capability
                )));
            }
        }

        for requirement in &manifest.requires.capabilities {
            VersionReq::parse(&requirement.version).map_err(|_| {
                PluginError::validation(format!(
                    "plugin \"{}\" uses invalid capability version constraint \"{}\" for \"{}\"",
                    manifest.id, requirement.version, requirement.capability
                ))
            })?;
        }
        Ok(())
    }

    fn validate_provider_matches(
        manifest: &PluginManifest,
        providers: &[PluginCapabilityProvider],
    ) -> Result<()> {
        if providers.len() != manifest.provides.len() {
            return Err(PluginError::validation(format!(
                "plugin \"{}\" declares {} provisions but supplies {} implementations",
                manifest.id,
                manifest.provides.len(),
                providers.len()
            )));
        }

        let mut implementations = HashMap::new();
        for provider in providers {
            let normalized =
                normalize_version(&provider.capability_api_version).ok_or_else(|| {
                    PluginError::validation(format!(
                        "plugin \"{}\" uses invalid implementation API version \"{}\" for \"{}\"",
                        manifest.id, provider.capability_api_version, provider.capability_id
                    ))
                })?;
            if implementations
                .insert(provider.capability_id.clone(), normalized)
                .is_some()
            {
                return Err(PluginError::validation(format!(
                    "plugin \"{}\" implements capability \"{}\" more than once",
                    manifest.id, provider.capability_id
                )));
            }
        }

        for provision in &manifest.provides {
            let declared = normalize_version(&provision.api_version).ok_or_else(|| {
                PluginError::validation(format!(
                    "plugin \"{}\" uses invalid API version \"{}\" for \"{}\"",
                    manifest.id, provision.api_version, provision.capability
                ))
            })?;
            match implementations.get(&provision.capability) {
                Some(implemented) if *implemented == declared => {}
                Some(implemented) => {
                    return Err(PluginError::validation(format!(
                        "plugin \"{}\" implements \"{}\" at API version {}, but declares {}",
                        manifest.id, provision.capability, implemented, declared
                    )));
                }
                None => {
                    return Err(PluginError::validation(format!(
                        "plugin \"{}\" declares capability \"{}\" without an implementation",
                        manifest.id, provision.capability
                    )));
                }
            }
        }
        Ok(())
    }

    fn check_dependencies(&self, manifest: &PluginManifest) -> Result<()> {
        for requirement in &manifest.requires.capabilities {
            let capability = self
                .registry
                .get_capability(&requirement.capability)?
                .ok_or_else(|| {
                    PluginError::dependency(format!(
                        "plugin \"{}\" requires missing capability \"{}\"",
                        manifest.id, requirement.capability
                    ))
                })?;
            let requirement_version = VersionReq::parse(&requirement.version).map_err(|_| {
                PluginError::dependency(format!(
                    "plugin \"{}\" has invalid capability version constraint \"{}\" for \"{}\"",
                    manifest.id, requirement.version, requirement.capability
                ))
            })?;
            let registered_version =
                normalize_version(&capability.api_version).ok_or_else(|| {
                    PluginError::dependency(format!(
                        "registered capability \"{}\" has invalid API version \"{}\"",
                        capability.id, capability.api_version
                    ))
                })?;
            if !requirement_version.matches(&registered_version) {
                return Err(PluginError::dependency(format!(
                    "plugin \"{}\" requires {}@{} but the registry provides {}",
                    manifest.id,
                    requirement.capability,
                    requirement.version,
                    capability.api_version
                )));
            }
            if self
                .registry
                .get_active_provider(&requirement.capability)?
                .is_none()
            {
                return Err(PluginError::dependency(format!(
                    "plugin \"{}\" requires \"{}\", but the capability has no active provider",
                    manifest.id, requirement.capability
                )));
            }
        }

        let state = self.read_state()?;
        for required_plugin in &manifest.requires.plugins {
            let loaded = state.plugins.get(required_plugin);
            if !loaded.is_some_and(|plugin| {
                matches!(plugin.status, PluginStatus::Loaded | PluginStatus::Enabled)
            }) {
                return Err(PluginError::dependency(format!(
                    "plugin \"{}\" requires missing or inactive plugin \"{}\"",
                    manifest.id, required_plugin
                )));
            }
        }
        Ok(())
    }

    fn reserve_lifecycle(&self, plugin_id: &str, operation: &'static str) -> Result<()> {
        let mut state = self.write_state()?;
        if let Some(active) = state.lifecycle_operations.get(plugin_id) {
            return Err(PluginError::lifecycle(format!(
                "plugin \"{plugin_id}\" is already {active}"
            )));
        }
        state
            .lifecycle_operations
            .insert(plugin_id.to_string(), operation);
        Ok(())
    }

    fn release_lifecycle(&self, plugin_id: &str) {
        if let Ok(mut state) = self.state.write() {
            state.lifecycle_operations.remove(plugin_id);
        }
    }

    pub async fn load_plugin(&self, plugin: Arc<dyn ModusPlugin>) -> Result<LoadedPluginInfo> {
        let manifest = plugin.manifest();
        Self::validate_manifest(&manifest)?;
        let plugin_id = manifest.id.clone();

        {
            let mut state = self.write_state()?;
            if state.plugins.contains_key(&plugin_id) {
                return Err(PluginError::lifecycle(format!(
                    "plugin \"{plugin_id}\" is already loaded; unload it before loading again"
                )));
            }
            if !state.loading_plugin_ids.insert(plugin_id.clone()) {
                return Err(PluginError::lifecycle(format!(
                    "plugin \"{plugin_id}\" is already loading"
                )));
            }
        }

        let result = self.load_plugin_inner(plugin, manifest).await;
        if let Ok(mut state) = self.state.write() {
            state.loading_plugin_ids.remove(&plugin_id);
        }
        result
    }

    async fn load_plugin_inner(
        &self,
        plugin: Arc<dyn ModusPlugin>,
        manifest: PluginManifest,
    ) -> Result<LoadedPluginInfo> {
        self.check_dependencies(&manifest)?;
        let plugin_id = manifest.id.clone();
        let implementations = plugin.providers();
        Self::validate_provider_matches(&manifest, &implementations)?;

        let mut registered_capabilities = Vec::new();
        let mut created_capabilities = Vec::new();

        let registration_result = (|| {
            for provision in &manifest.provides {
                let normalized_api_version = normalize_version(&provision.api_version)
                    .map(|version| version.to_string())
                    .ok_or_else(|| {
                        PluginError::validation(format!(
                            "invalid API version \"{}\" for \"{}\"",
                            provision.api_version, provision.capability
                        ))
                    })?;

                if self
                    .registry
                    .get_capability(&provision.capability)?
                    .is_none()
                {
                    if matches!(
                        manifest.trust_level,
                        TrustLevel::Core | TrustLevel::Official
                    ) {
                        self.registry.register_capability(Capability {
                            id: provision.capability.clone(),
                            api_version: normalized_api_version.clone(),
                            replaceable: true,
                            dependencies: Vec::new(),
                            metadata: CapabilityMetadata {
                                description: Some(format!("Provided by {plugin_id}")),
                                category: None,
                                stability: None,
                                tags: vec![
                                    provision
                                        .capability
                                        .split('.')
                                        .next()
                                        .unwrap_or("plugin")
                                        .to_string(),
                                ],
                            },
                        })?;
                        created_capabilities.push(provision.capability.clone());
                    } else {
                        return Err(PluginError::dependency(format!(
                            "capability \"{}\" is not registered in the capability registry",
                            provision.capability
                        )));
                    }
                }

                let implementation = implementations
                    .iter()
                    .find(|provider| provider.capability_id == provision.capability)
                    .ok_or_else(|| {
                        PluginError::validation(format!(
                            "missing implementation for capability \"{}\"",
                            provision.capability
                        ))
                    })?;

                self.registry.register_provider(CapabilityProvider {
                    provider_id: plugin_id.clone(),
                    provider_version: manifest.version.clone(),
                    capability_id: provision.capability.clone(),
                    capability_api_version: normalized_api_version,
                    trust_level: manifest.trust_level,
                    permissions: manifest.permissions.clone(),
                    implementation: implementation.implementation.clone(),
                    registered_at_ms: now_ms(),
                    metadata: CapabilityProviderMetadata {
                        author: Some(manifest.author.clone()),
                        description: Some(manifest.description.clone()),
                        homepage: None,
                        avg_latency_ms: None,
                        max_latency_ms: None,
                    },
                })?;
                registered_capabilities.push(provision.capability.clone());

                let active = self.registry.get_active_provider(&provision.capability)?;
                if active.as_ref().is_none_or(|active| {
                    active.provider_id == "@modus/core" || manifest.trust_level == TrustLevel::Core
                }) {
                    let _ = self
                        .registry
                        .activate_provider(&provision.capability, &plugin_id);
                }
            }
            Ok::<(), PluginError>(())
        })();

        if let Err(error) = registration_result {
            self.rollback_registration(&plugin_id, &registered_capabilities, &created_capabilities);
            return Err(error);
        }

        if let Err(error) = plugin.on_load().await {
            self.rollback_registration(&plugin_id, &registered_capabilities, &created_capabilities);
            return Err(PluginError::lifecycle(format!(
                "plugin \"{plugin_id}\" onLoad hook failed: {error}"
            )));
        }

        let loaded = LoadedPlugin {
            plugin,
            manifest,
            status: PluginStatus::Loaded,
            loaded_at_ms: now_ms(),
            error: None,
        };
        let info = loaded.info();
        self.write_state()?.plugins.insert(plugin_id, loaded);
        Ok(info)
    }

    fn rollback_registration(
        &self,
        plugin_id: &str,
        registered_capabilities: &[String],
        created_capabilities: &[String],
    ) {
        for capability_id in registered_capabilities {
            let _ = self
                .registry
                .force_unregister_provider(capability_id, plugin_id);
        }
        for capability_id in created_capabilities {
            let _ = self.registry.remove_capability_if_unprovided(capability_id);
        }
    }

    pub async fn enable_plugin(&self, plugin_id: &str) -> Result<()> {
        self.reserve_lifecycle(plugin_id, "enabling")?;
        let result = self.enable_plugin_inner(plugin_id).await;
        self.release_lifecycle(plugin_id);
        result
    }

    async fn enable_plugin_inner(&self, plugin_id: &str) -> Result<()> {
        let plugin = {
            let state = self.read_state()?;
            state.plugins.get(plugin_id).map(|loaded| {
                (
                    loaded.plugin.clone(),
                    loaded.manifest.clone(),
                    loaded.status,
                )
            })
        }
        .ok_or_else(|| PluginError::lifecycle(format!("plugin \"{plugin_id}\" is not loaded")))?;

        let (plugin, manifest, status) = plugin;
        if status == PluginStatus::Enabled {
            return Ok(());
        }
        if self.registry.is_provider_quarantined(plugin_id)? {
            return Err(PluginError::lifecycle(format!(
                "plugin \"{plugin_id}\" is quarantined and requires host recovery"
            )));
        }
        if let Err(error) = plugin.on_enable().await {
            let mut state = match self.write_state() {
                Ok(state) => state,
                Err(state_error) => return Err(state_error),
            };
            if let Some(loaded) = state.plugins.get_mut(plugin_id) {
                loaded.status = PluginStatus::Error;
                loaded.error = Some(error.to_string());
            }
            drop(state);
            return Err(PluginError::lifecycle(format!(
                "failed to enable plugin \"{plugin_id}\": {error}"
            )));
        }
        for provision in &manifest.provides {
            let _ = self
                .registry
                .activate_provider(&provision.capability, plugin_id);
        }
        if let Some(loaded) = self.write_state()?.plugins.get_mut(plugin_id) {
            loaded.status = PluginStatus::Enabled;
            loaded.error = None;
        }
        Ok(())
    }

    pub async fn disable_plugin(&self, plugin_id: &str) -> Result<()> {
        self.reserve_lifecycle(plugin_id, "disabling")?;
        let result = self.disable_plugin_inner(plugin_id).await;
        self.release_lifecycle(plugin_id);
        result
    }

    async fn disable_plugin_inner(&self, plugin_id: &str) -> Result<()> {
        let (plugin, manifest, status) = {
            let state = self.read_state()?;
            state.plugins.get(plugin_id).map(|loaded| {
                (
                    loaded.plugin.clone(),
                    loaded.manifest.clone(),
                    loaded.status,
                )
            })
        }
        .ok_or_else(|| PluginError::lifecycle(format!("plugin \"{plugin_id}\" is not loaded")))?;

        if status == PluginStatus::Disabled {
            return Ok(());
        }
        plugin.on_disable().await.map_err(|error| {
            PluginError::lifecycle(format!("failed to disable plugin \"{plugin_id}\": {error}"))
        })?;
        for provision in &manifest.provides {
            let _ = self
                .registry
                .deactivate_provider(&provision.capability, plugin_id);
        }
        if let Some(loaded) = self.write_state()?.plugins.get_mut(plugin_id) {
            loaded.status = PluginStatus::Disabled;
        }
        Ok(())
    }

    pub async fn unload_plugin(&self, plugin_id: &str) -> Result<()> {
        self.reserve_lifecycle(plugin_id, "unloading")?;
        let result = self.unload_plugin_inner(plugin_id).await;
        self.release_lifecycle(plugin_id);
        result
    }

    async fn unload_plugin_inner(&self, plugin_id: &str) -> Result<()> {
        let (plugin, manifest, status) = {
            let state = self.read_state()?;
            state.plugins.get(plugin_id).map(|loaded| {
                (
                    loaded.plugin.clone(),
                    loaded.manifest.clone(),
                    loaded.status,
                )
            })
        }
        .ok_or_else(|| PluginError::lifecycle(format!("plugin \"{plugin_id}\" is not loaded")))?;

        self.registry.quarantine_provider(plugin_id)?;
        if status == PluginStatus::Enabled {
            self.disable_plugin_inner(plugin_id).await?;
        }
        for provision in &manifest.provides {
            self.registry
                .unregister_provider(&provision.capability, plugin_id)?;
        }
        plugin.on_unload().await.map_err(|error| {
            PluginError::lifecycle(format!(
                "plugin \"{plugin_id}\" onUnload hook failed: {error}"
            ))
        })?;
        if let Some(loaded) = self.write_state()?.plugins.get_mut(plugin_id) {
            loaded.status = PluginStatus::Unloaded;
        }
        self.write_state()?.plugins.remove(plugin_id);
        let _ = self.registry.clear_provider_quarantine(plugin_id);
        Ok(())
    }

    pub fn get_plugin(&self, plugin_id: &str) -> Result<Option<LoadedPluginInfo>> {
        Ok(self
            .read_state()?
            .plugins
            .get(plugin_id)
            .map(LoadedPlugin::info))
    }

    pub fn list_plugins(&self) -> Result<Vec<LoadedPluginInfo>> {
        Ok(self
            .read_state()?
            .plugins
            .values()
            .map(LoadedPlugin::info)
            .collect())
    }
}

pub(crate) fn normalize_version(version: &str) -> Option<Version> {
    if let Ok(version) = Version::parse(version) {
        return Some(version);
    }
    let parts: Vec<&str> = version.split('.').collect();
    if parts.is_empty() || parts.len() > 2 {
        return None;
    }
    let major = parts.first()?.parse::<u64>().ok()?;
    let minor = if parts.len() == 2 {
        parts[1].parse::<u64>().ok()?
    } else {
        0
    };
    Version::parse(&format!("{major}.{minor}.0")).ok()
}
