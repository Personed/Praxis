use crate::types::{
    Capability, CapabilityProvenance, CapabilityProvider, CapabilityProviderDescriptor,
    DiscoveredCapability, ProviderIdentity,
};
use crate::{PluginError, Result, now_ms};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::Instant;

#[derive(Default)]
struct UsageMetrics {
    usage_count: u64,
    error_count: u64,
    total_latency_ms: u128,
    last_used_ms: Option<u64>,
}

#[derive(Default)]
struct RegistryState {
    capabilities: HashMap<String, Capability>,
    providers: HashMap<String, Vec<CapabilityProvider>>,
    active_providers: HashMap<String, String>,
    quarantined_provider_ids: HashSet<String>,
    metrics: HashMap<String, UsageMetrics>,
}

/// Multi-provider capability registry with provenance and fail-closed dispatch.
pub struct CapabilityRegistry {
    state: RwLock<RegistryState>,
}

impl Default for CapabilityRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl CapabilityRegistry {
    pub fn new() -> Self {
        Self {
            state: RwLock::new(RegistryState::default()),
        }
    }

    fn read_state(&self) -> Result<RwLockReadGuard<'_, RegistryState>> {
        self.state.read().map_err(|_| PluginError::PoisonedState)
    }

    fn write_state(&self) -> Result<RwLockWriteGuard<'_, RegistryState>> {
        self.state.write().map_err(|_| PluginError::PoisonedState)
    }

    pub fn register_capability(&self, capability: Capability) -> Result<()> {
        let mut state = self.write_state()?;
        if let Some(existing) = state.capabilities.get(&capability.id) {
            if existing.api_version != capability.api_version {
                return Err(PluginError::conflict(format!(
                    "Capability \"{}\" is already registered with version {}; cannot overwrite with {}",
                    capability.id, existing.api_version, capability.api_version
                )));
            }
            return Ok(());
        }
        state.capabilities.insert(capability.id.clone(), capability);
        Ok(())
    }

    pub fn remove_capability_if_unprovided(&self, capability_id: &str) -> Result<bool> {
        let mut state = self.write_state()?;
        if state
            .providers
            .get(capability_id)
            .is_some_and(|providers| !providers.is_empty())
        {
            return Ok(false);
        }
        state.capabilities.remove(capability_id);
        state.active_providers.remove(capability_id);
        state.providers.remove(capability_id);
        Ok(true)
    }

    pub fn get_capability(&self, capability_id: &str) -> Result<Option<Capability>> {
        Ok(self.read_state()?.capabilities.get(capability_id).cloned())
    }

    pub fn list_capabilities(&self) -> Result<Vec<Capability>> {
        Ok(self.read_state()?.capabilities.values().cloned().collect())
    }

    pub fn register_provider(&self, provider: CapabilityProvider) -> Result<()> {
        let mut state = self.write_state()?;
        let capability = state
            .capabilities
            .get(&provider.capability_id)
            .cloned()
            .ok_or_else(|| PluginError::NoProvider {
                capability_id: provider.capability_id.clone(),
            })?;

        if capability.api_version != provider.capability_api_version {
            return Err(PluginError::IncompatibleApiVersion {
                capability_id: provider.capability_id,
                expected: capability.api_version,
                provided: provider.capability_api_version,
            });
        }

        let providers = state
            .providers
            .entry(provider.capability_id.clone())
            .or_default();

        if !capability.replaceable
            && !providers.is_empty()
            && !providers
                .iter()
                .any(|item| item.provider_id == provider.provider_id)
        {
            return Err(PluginError::conflict(format!(
                "Capability \"{}\" is non-replaceable; additional providers cannot be registered",
                provider.capability_id
            )));
        }

        if let Some(existing_index) = providers
            .iter()
            .position(|item| item.provider_id == provider.provider_id)
        {
            let existing = &providers[existing_index];
            if !capability.replaceable
                && !Arc::ptr_eq(&existing.implementation, &provider.implementation)
            {
                return Err(PluginError::conflict(format!(
                    "Capability \"{}\" is non-replaceable; provider \"{}\" cannot be replaced",
                    provider.capability_id, provider.provider_id
                )));
            }
            providers[existing_index] = provider.clone();
        } else {
            providers.push(provider.clone());
        }

        state
            .active_providers
            .entry(provider.capability_id.clone())
            .or_insert_with(|| provider.provider_id.clone());
        Ok(())
    }

    pub fn get_active_provider(
        &self,
        capability_id: &str,
    ) -> Result<Option<CapabilityProviderDescriptor>> {
        let state = self.read_state()?;
        let active_id = match state.active_providers.get(capability_id) {
            Some(active_id) => active_id,
            None => return Ok(None),
        };
        let providers = state
            .providers
            .get(capability_id)
            .cloned()
            .unwrap_or_default();
        let provider = if state.quarantined_provider_ids.contains(active_id) {
            providers.iter().find(|provider| {
                !state
                    .quarantined_provider_ids
                    .contains(&provider.provider_id)
            })
        } else {
            providers
                .iter()
                .find(|provider| provider.provider_id == *active_id)
        };
        Ok(provider.map(CapabilityProviderDescriptor::from))
    }

    pub fn list_providers(&self, capability_id: &str) -> Result<Vec<CapabilityProviderDescriptor>> {
        let state = self.read_state()?;
        Ok(state
            .providers
            .get(capability_id)
            .into_iter()
            .flatten()
            .filter(|provider| {
                !state
                    .quarantined_provider_ids
                    .contains(&provider.provider_id)
            })
            .map(CapabilityProviderDescriptor::from)
            .collect())
    }

    pub fn activate_provider(&self, capability_id: &str, provider_id: &str) -> Result<()> {
        let mut state = self.write_state()?;
        let capability = state.capabilities.get(capability_id).ok_or_else(|| {
            PluginError::conflict(format!("Unknown capability \"{capability_id}\""))
        })?;

        if !capability.replaceable
            && state
                .active_providers
                .get(capability_id)
                .is_some_and(|current| current != provider_id)
        {
            return Err(PluginError::conflict(format!(
                "Capability \"{capability_id}\" is non-replaceable; active provider cannot be changed"
            )));
        }

        if state.quarantined_provider_ids.contains(provider_id) {
            return Err(PluginError::conflict(format!(
                "Provider \"{provider_id}\" is quarantined"
            )));
        }

        let exists = state.providers.get(capability_id).is_some_and(|providers| {
            providers
                .iter()
                .any(|provider| provider.provider_id == provider_id)
        });
        if !exists {
            return Err(PluginError::NoProvider {
                capability_id: capability_id.to_string(),
            });
        }
        state
            .active_providers
            .insert(capability_id.to_string(), provider_id.to_string());
        Ok(())
    }

    pub fn deactivate_provider(&self, capability_id: &str, provider_id: &str) -> Result<bool> {
        let mut state = self.write_state()?;
        if state.active_providers.get(capability_id) != Some(&provider_id.to_string()) {
            return Ok(false);
        }
        let fallback = state.providers.get(capability_id).and_then(|providers| {
            providers
                .iter()
                .find(|provider| provider.provider_id != provider_id)
                .map(|provider| provider.provider_id.clone())
        });
        if let Some(fallback) = fallback {
            state
                .active_providers
                .insert(capability_id.to_string(), fallback);
        } else {
            state.active_providers.remove(capability_id);
        }
        Ok(true)
    }

    pub fn unregister_provider(&self, capability_id: &str, provider_id: &str) -> Result<bool> {
        self.unregister_provider_inner(capability_id, provider_id, false)
    }

    pub(crate) fn force_unregister_provider(
        &self,
        capability_id: &str,
        provider_id: &str,
    ) -> Result<bool> {
        self.unregister_provider_inner(capability_id, provider_id, true)
    }

    fn unregister_provider_inner(
        &self,
        capability_id: &str,
        provider_id: &str,
        force: bool,
    ) -> Result<bool> {
        let mut state = self.write_state()?;
        let capability = state.capabilities.get(capability_id).cloned();
        let quarantined_provider_ids = state.quarantined_provider_ids.clone();
        let providers = state
            .providers
            .entry(capability_id.to_string())
            .or_default();
        let Some(index) = providers
            .iter()
            .position(|provider| provider.provider_id == provider_id)
        else {
            return Ok(false);
        };

        if !force
            && capability
                .as_ref()
                .is_some_and(|capability| !capability.replaceable)
            && providers.len() == 1
        {
            return Err(PluginError::conflict(format!(
                "Capability \"{capability_id}\" is non-replaceable; its last provider cannot be removed"
            )));
        }

        providers.remove(index);
        let fallback = providers
            .iter()
            .find(|provider| !quarantined_provider_ids.contains(&provider.provider_id))
            .map(|provider| provider.provider_id.clone());
        if providers.is_empty() {
            state.providers.remove(capability_id);
        }
        if state.active_providers.get(capability_id) == Some(&provider_id.to_string()) {
            if let Some(fallback) = fallback {
                state
                    .active_providers
                    .insert(capability_id.to_string(), fallback);
            } else {
                state.active_providers.remove(capability_id);
            }
        }
        Ok(true)
    }

    pub fn quarantine_provider(&self, provider_id: &str) -> Result<()> {
        let mut state = self.write_state()?;
        state
            .quarantined_provider_ids
            .insert(provider_id.to_string());
        let capability_ids: Vec<String> = state
            .active_providers
            .iter()
            .filter(|(_, active_id)| active_id.as_str() == provider_id)
            .map(|(capability_id, _)| capability_id.clone())
            .collect();
        for capability_id in capability_ids {
            let fallback = state.providers.get(&capability_id).and_then(|providers| {
                providers
                    .iter()
                    .find(|provider| {
                        !state
                            .quarantined_provider_ids
                            .contains(&provider.provider_id)
                    })
                    .map(|provider| provider.provider_id.clone())
            });
            if let Some(fallback) = fallback {
                state.active_providers.insert(capability_id, fallback);
            } else {
                state.active_providers.remove(&capability_id);
            }
        }
        Ok(())
    }

    pub fn clear_provider_quarantine(&self, provider_id: &str) -> Result<()> {
        self.write_state()?
            .quarantined_provider_ids
            .remove(provider_id);
        Ok(())
    }

    pub fn is_provider_quarantined(&self, provider_id: &str) -> Result<bool> {
        Ok(self
            .read_state()?
            .quarantined_provider_ids
            .contains(provider_id))
    }

    pub async fn execute(&self, capability_id: &str, context: Value) -> Result<Value> {
        let implementation = {
            let state = self.read_state()?;
            let active_id = state.active_providers.get(capability_id).ok_or_else(|| {
                PluginError::NoProvider {
                    capability_id: capability_id.to_string(),
                }
            })?;
            let provider = state
                .providers
                .get(capability_id)
                .and_then(|providers| {
                    if state.quarantined_provider_ids.contains(active_id) {
                        providers.iter().find(|provider| {
                            !state
                                .quarantined_provider_ids
                                .contains(&provider.provider_id)
                        })
                    } else {
                        providers
                            .iter()
                            .find(|provider| provider.provider_id == *active_id)
                    }
                })
                .ok_or_else(|| PluginError::NoProvider {
                    capability_id: capability_id.to_string(),
                })?;
            provider.implementation.clone()
        };

        let started = Instant::now();
        let result = implementation.execute(context).await;
        let latency_ms = started.elapsed().as_millis();
        let mut state = self.write_state()?;
        let metrics = state.metrics.entry(capability_id.to_string()).or_default();
        metrics.usage_count += 1;
        if result.is_err() {
            metrics.error_count += 1;
        }
        metrics.total_latency_ms += latency_ms;
        metrics.last_used_ms = Some(now_ms());
        result
    }

    pub fn provenance(&self, capability_id: &str) -> Result<Option<CapabilityProvenance>> {
        let state = self.read_state()?;
        let Some(capability) = state.capabilities.get(capability_id) else {
            return Ok(None);
        };
        let providers = state
            .providers
            .get(capability_id)
            .cloned()
            .unwrap_or_default();
        let active_id = state.active_providers.get(capability_id);
        let active_provider = active_id.and_then(|active_id| {
            providers
                .iter()
                .find(|provider| provider.provider_id == *active_id)
                .map(provider_identity)
        });
        let alternative_providers = providers
            .iter()
            .filter(|provider| Some(&provider.provider_id) != active_id)
            .filter(|provider| {
                !state
                    .quarantined_provider_ids
                    .contains(&provider.provider_id)
            })
            .map(provider_identity)
            .collect();
        let metrics = state.metrics.get(capability_id);
        let usage_count = metrics.map(|metrics| metrics.usage_count).unwrap_or(0);
        let error_count = metrics.map(|metrics| metrics.error_count).unwrap_or(0);
        let avg_latency_ms = metrics.and_then(|metrics| {
            (metrics.usage_count > 0)
                .then(|| metrics.total_latency_ms as f64 / metrics.usage_count as f64)
        });
        Ok(Some(CapabilityProvenance {
            capability: capability.id.clone(),
            api_version: capability.api_version.clone(),
            active_provider,
            alternative_providers,
            usage_count,
            last_used_ms: metrics.and_then(|metrics| metrics.last_used_ms),
            error_rate: if usage_count == 0 {
                0.0
            } else {
                error_count as f64 / usage_count as f64
            },
            avg_latency_ms,
        }))
    }

    pub fn discover(&self) -> Result<Vec<DiscoveredCapability>> {
        let state = self.read_state()?;
        Ok(state
            .capabilities
            .values()
            .map(|capability| {
                let providers = state
                    .providers
                    .get(&capability.id)
                    .cloned()
                    .unwrap_or_default();
                let active_id = state.active_providers.get(&capability.id);
                let active_provider = active_id.and_then(|active_id| {
                    providers
                        .iter()
                        .find(|provider| provider.provider_id == *active_id)
                        .map(provider_identity)
                });
                let alternative_providers = providers
                    .iter()
                    .filter(|provider| Some(&provider.provider_id) != active_id)
                    .filter(|provider| {
                        !state
                            .quarantined_provider_ids
                            .contains(&provider.provider_id)
                    })
                    .map(provider_identity)
                    .collect();
                DiscoveredCapability {
                    id: capability.id.clone(),
                    api_version: capability.api_version.clone(),
                    replaceable: capability.replaceable,
                    active_provider,
                    alternative_providers,
                }
            })
            .collect())
    }
}

fn provider_identity(provider: &CapabilityProvider) -> ProviderIdentity {
    ProviderIdentity {
        id: provider.provider_id.clone(),
        version: provider.provider_version.clone(),
        trust_level: provider.trust_level,
    }
}
