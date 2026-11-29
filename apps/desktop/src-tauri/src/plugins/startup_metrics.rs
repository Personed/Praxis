use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub const STARTUP_METRICS_PLUGIN_ID: &str = "@modus/startup-metrics";
pub const CAPABILITY_RECORD: &str = "app.startup-metric";

const CAPABILITIES: [&str; 1] = [CAPABILITY_RECORD];
const FIRST_COMMIT: &str = "renderer.first-commit";
const HYDRATION_SETTLED: &str = "renderer.initial-hydration-settled";

fn invalid_input() -> PluginError {
  PluginError::execution("Invalid IPC payload for app:startup-metric: expected object")
}

fn enabled_from_env() -> bool {
  ["ELECTRON_RENDERER_URL", "MODUS_STARTUP_METRICS"]
    .iter()
    .any(|key| std::env::var_os(key).is_some_and(|value| !value.is_empty()))
}

pub struct StartupMetricsRuntime {
  started_at: Instant,
  recorded: Mutex<HashSet<String>>,
  enabled: bool,
}

impl StartupMetricsRuntime {
  pub fn new(enabled: bool) -> Self {
    Self {
      started_at: Instant::now(),
      recorded: Mutex::new(HashSet::new()),
      enabled,
    }
  }

  fn process_elapsed_ms(&self) -> u128 {
    self.started_at.elapsed().as_millis()
  }

  fn record(&self, milestone: &str, renderer_elapsed_ms: f64) -> Option<String> {
    let mut recorded = self.recorded.lock().ok()?;
    if !recorded.insert(milestone.to_string()) {
      return None;
    }
    Some(format!(
      "[startup] {milestone} process={}ms renderer={}ms",
      self.process_elapsed_ms(),
      renderer_elapsed_ms.round() as u64
    ))
  }

  fn mark(&self, milestone: &str, renderer_elapsed_ms: f64) {
    let line = self.record(milestone, renderer_elapsed_ms);
    if self.enabled && let Some(line) = line {
      log::info!("{line}");
    }
  }
}

fn parse_metric(input: &Value) -> PluginResult<(&str, f64)> {
  let Some(object) = input.as_object() else {
    return Err(invalid_input());
  };
  let Some(milestone) = object.get("milestone").and_then(Value::as_str) else {
    return Err(invalid_input());
  };
  if !matches!(milestone, FIRST_COMMIT | HYDRATION_SETTLED) {
    return Err(invalid_input());
  }
  let Some(elapsed) = object.get("rendererElapsedMs").and_then(Value::as_f64) else {
    return Err(invalid_input());
  };
  if elapsed < 0.0 {
    return Err(invalid_input());
  }
  Ok((milestone, elapsed))
}

struct StartupMetricCapability {
  runtime: Arc<StartupMetricsRuntime>,
}

impl CapabilityImplementation for StartupMetricCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      let (milestone, elapsed) = parse_metric(&context)?;
      self.runtime.mark(milestone, elapsed);
      Ok(Value::Null)
    })
  }
}

pub struct StartupMetricsPlugin {
  runtime: Arc<StartupMetricsRuntime>,
}

impl StartupMetricsPlugin {
  pub fn new() -> Self {
    Self {
      runtime: Arc::new(StartupMetricsRuntime::new(enabled_from_env())),
    }
  }

  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: STARTUP_METRICS_PLUGIN_ID.to_string(),
      name: "Modus Startup Metrics".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Renderer startup milestone recording and diagnostics".to_string(),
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

impl ModusPlugin for StartupMetricsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    vec![PluginCapabilityProvider {
      capability_id: CAPABILITY_RECORD.to_string(),
      capability_api_version: "1.0.0".to_string(),
      implementation: Arc::new(StartupMetricCapability {
        runtime: self.runtime.clone(),
      }),
    }]
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn accepts_only_renderer_milestones_and_nonnegative_elapsed() {
    assert!(parse_metric(&serde_json::json!({
      "milestone": FIRST_COMMIT,
      "rendererElapsedMs": 12.5,
    }))
    .is_ok());
    assert!(parse_metric(&serde_json::json!({
      "milestone": FIRST_COMMIT,
      "rendererElapsedMs": -1,
    }))
    .is_err());
    assert!(parse_metric(&serde_json::json!({
      "milestone": "main.entry",
      "rendererElapsedMs": 1,
    }))
    .is_err());
    assert!(parse_metric(&serde_json::json!({ "milestone": FIRST_COMMIT })).is_err());
  }

  #[test]
  fn records_each_milestone_once() {
    let runtime = StartupMetricsRuntime::new(false);
    let first = runtime.record(FIRST_COMMIT, 10.4);
    let duplicate = runtime.record(FIRST_COMMIT, 20.0);
    let second = runtime.record(HYDRATION_SETTLED, 20.0);
    assert!(first.is_some_and(|line| line.contains("renderer=10ms")));
    assert!(duplicate.is_none());
    assert!(second.is_some_and(|line| line.contains("renderer=20ms")));
  }

  #[test]
  fn duplicate_milestone_is_ignored_even_when_logging_disabled() {
    let runtime = StartupMetricsRuntime::new(false);
    runtime.mark(FIRST_COMMIT, 1.0);
    assert!(runtime.record(FIRST_COMMIT, 2.0).is_none());
  }

  #[test]
  fn manifest_exposes_startup_metric_capability() {
    let manifest = StartupMetricsPlugin::manifest_definition();
    assert_eq!(manifest.provides.len(), 1);
    assert_eq!(manifest.provides[0].capability, CAPABILITY_RECORD);
  }
}
