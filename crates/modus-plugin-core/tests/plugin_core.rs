use modus_plugin_core::{
    CapabilityFuture, CapabilityImplementation, CapabilityProvision, PluginCapabilityProvider,
    PluginHost, PluginManifest, PluginPermissions, PluginRequirements, PluginStatus, TrustLevel,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

struct StaticImplementation {
    output: Value,
}

impl CapabilityImplementation for StaticImplementation {
    fn execute<'a>(&'a self, _context: Value) -> CapabilityFuture<'a> {
        Box::pin(async move { Ok(self.output.clone()) })
    }
}

struct TestPlugin {
    manifest: PluginManifest,
    output: Value,
    load_calls: Arc<AtomicUsize>,
    fail_load: bool,
}

impl TestPlugin {
    fn new(id: &str, capability: &str, output: Value) -> Self {
        Self::with_trust(id, capability, output, TrustLevel::Core)
    }

    fn with_trust(id: &str, capability: &str, output: Value, trust_level: TrustLevel) -> Self {
        Self {
            manifest: PluginManifest {
                id: id.to_string(),
                name: format!("{id} test plugin"),
                version: "1.0.0".to_string(),
                author: "Modus".to_string(),
                description: "test plugin".to_string(),
                trust_level,
                provides: vec![CapabilityProvision {
                    capability: capability.to_string(),
                    api_version: "1.0".to_string(),
                    config: None,
                }],
                requires: PluginRequirements {
                    modus: ">=0.1.0".to_string(),
                    capabilities: Vec::new(),
                    plugins: Vec::new(),
                },
                permissions: PluginPermissions::default(),
            },
            output,
            load_calls: Arc::new(AtomicUsize::new(0)),
            fail_load: false,
        }
    }
}

impl modus_plugin_core::ModusPlugin for TestPlugin {
    fn manifest(&self) -> PluginManifest {
        self.manifest.clone()
    }

    fn providers(&self) -> Vec<PluginCapabilityProvider> {
        self.manifest
            .provides
            .iter()
            .map(|provision| PluginCapabilityProvider {
                capability_id: provision.capability.clone(),
                capability_api_version: provision.api_version.clone(),
                implementation: Arc::new(StaticImplementation {
                    output: self.output.clone(),
                }),
            })
            .collect()
    }

    fn on_load<'a>(&'a self) -> modus_plugin_core::PluginFuture<'a> {
        Box::pin(async move {
            self.load_calls.fetch_add(1, Ordering::SeqCst);
            if self.fail_load {
                Err(modus_plugin_core::PluginError::execution(
                    "intentional load failure",
                ))
            } else {
                Ok(())
            }
        })
    }
}

#[tokio::test]
async fn load_enable_execute_and_provenance() {
    let host = PluginHost::default();
    let plugin = Arc::new(TestPlugin::new(
        "@modus/test",
        "test.echo",
        json!({ "ok": true }),
    ));

    let loaded = host.load_plugin(plugin).await.expect("plugin loads");
    assert_eq!(loaded.status, PluginStatus::Loaded);

    host.enable_plugin("@modus/test")
        .await
        .expect("plugin enables");
    let value = host
        .registry()
        .execute("test.echo", json!({ "input": 1 }))
        .await
        .expect("capability executes");
    assert_eq!(value, json!({ "ok": true }));

    let provenance = host
        .registry()
        .provenance("test.echo")
        .expect("provenance query succeeds")
        .expect("capability has provenance");
    assert_eq!(provenance.usage_count, 1);
    assert_eq!(provenance.error_rate, 0.0);
    assert_eq!(
        provenance.active_provider.expect("active provider").id,
        "@modus/test"
    );
}

#[tokio::test]
async fn disable_stops_dispatch_and_enable_restores_it() {
    let host = PluginHost::default();
    host.load_plugin(Arc::new(TestPlugin::new(
        "@modus/test",
        "test.toggle",
        json!(1),
    )))
    .await
    .expect("plugin loads");
    host.enable_plugin("@modus/test")
        .await
        .expect("plugin enables");

    host.disable_plugin("@modus/test")
        .await
        .expect("plugin disables");
    let error = host
        .registry()
        .execute("test.toggle", json!(null))
        .await
        .expect_err("disabled plugin stops serving");
    assert!(matches!(
        error,
        modus_plugin_core::PluginError::NoProvider { .. }
    ));

    host.enable_plugin("@modus/test")
        .await
        .expect("plugin re-enables");
    assert_eq!(
        host.registry()
            .execute("test.toggle", json!(null))
            .await
            .expect("capability executes again"),
        json!(1)
    );
}

#[tokio::test]
async fn replacement_provider_falls_back_when_unloaded() {
    let host = PluginHost::default();
    host.load_plugin(Arc::new(TestPlugin::new(
        "@modus/base",
        "test.fallback",
        json!("base"),
    )))
    .await
    .expect("base loads");
    host.enable_plugin("@modus/base")
        .await
        .expect("base enables");

    host.load_plugin(Arc::new(TestPlugin::with_trust(
        "@modus/replacement",
        "test.fallback",
        json!("replacement"),
        TrustLevel::Official,
    )))
    .await
    .expect("replacement loads");
    host.enable_plugin("@modus/replacement")
        .await
        .expect("replacement enables");
    assert_eq!(
        host.registry()
            .execute("test.fallback", json!(null))
            .await
            .expect("replacement executes"),
        json!("replacement")
    );

    host.unload_plugin("@modus/replacement")
        .await
        .expect("replacement unloads");
    assert_eq!(
        host.registry()
            .execute("test.fallback", json!(null))
            .await
            .expect("base fallback executes"),
        json!("base")
    );
}

#[tokio::test]
async fn missing_required_capability_rejects_load() {
    let host = PluginHost::default();
    let mut plugin = TestPlugin::new("@modus/dependent", "test.dependent", json!(true));
    plugin
        .manifest
        .requires
        .capabilities
        .push(modus_plugin_core::CapabilityRequirement {
            capability: "test.missing".to_string(),
            version: "^1.0".to_string(),
        });

    let error = host
        .load_plugin(Arc::new(plugin))
        .await
        .expect_err("load is rejected");
    assert!(matches!(
        error,
        modus_plugin_core::PluginError::Dependency(_)
    ));
}

#[tokio::test]
async fn failed_load_hook_rolls_back_registration() {
    let host = PluginHost::default();
    let mut plugin = TestPlugin::new("@modus/failing", "test.rollback", json!(false));
    plugin.fail_load = true;
    let load_calls = plugin.load_calls.clone();

    host.load_plugin(Arc::new(plugin))
        .await
        .expect_err("load hook failure propagates");
    assert_eq!(load_calls.load(Ordering::SeqCst), 1);
    assert!(
        host.registry()
            .get_capability("test.rollback")
            .expect("registry query succeeds")
            .is_none(),
        "failed load must roll back the auto-created capability"
    );
    assert!(
        host.list_plugins()
            .expect("plugin list succeeds")
            .iter()
            .all(|plugin| plugin.manifest.id != "@modus/failing")
    );
}
