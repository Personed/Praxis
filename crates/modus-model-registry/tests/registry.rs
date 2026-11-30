use modus_model_registry::{builtin, catalog, models_json, registry};
use serde_json::{Map, Value, json};

fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn bundled() -> Vec<Value> {
    builtin::builtin_providers()
        .into_iter()
        .flat_map(|provider| builtin::builtin_models(provider).to_vec())
        .collect()
}

#[test]
fn registry_assembly_matches_live_pi_registry() {
    let fixture = fixture("registry-assembly.json");
    let manifest = self::fixture("native-provider-manifest.json");
    let oauth: Vec<&str> = fixture["oauthProviderIds"]
        .as_array()
        .unwrap()
        .iter()
        .map(|id| id.as_str().unwrap())
        .collect();
    let bundled = bundled();
    let empty = Map::new();
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let catalog = catalog::parse_model_catalog(&case["catalog"]).unwrap();
        let content = (!case["modelsJson"].is_null()).then(|| case["modelsJson"].to_string());
        let models_json = models_json::load_models_json(content.as_deref(), "models.json");
        let inspect: Vec<&str> = case["inspect"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p.as_str().unwrap())
            .collect();
        let inputs = registry::RegistryInputs {
            bundled: &bundled,
            models_json: &models_json,
            auth: &empty,
            catalog_providers: &catalog.providers,
            local_rows: case["localRows"].as_object().unwrap(),
            oauth_provider_ids: &oauth,
            native_manifest: &manifest,
            antigravity_has_project_id: case["antigravityHasProjectId"].as_bool().unwrap(),
        };
        let actual = match registry::assemble_registry(&inputs) {
            Err(error) => json!({ "error": error }),
            Ok(assembled) => {
                let mut order: Vec<&str> = Vec::new();
                for model in &assembled.models {
                    let provider = model["provider"].as_str().unwrap();
                    if !order.contains(&provider) {
                        order.push(provider);
                    }
                }
                let configs: Vec<Value> = assembled
                    .catalog_configs
                    .iter()
                    .map(|(p, c)| json!([p, c]))
                    .collect();
                let models: Vec<&Value> = assembled
                    .models
                    .iter()
                    .filter(|model| inspect.contains(&model["provider"].as_str().unwrap()))
                    .collect();
                json!({
                  "catalogConfigs": configs,
                  "providerOrder": order,
                  "models": models,
                  "reasoningCapabilities": assembled.reasoning_capabilities,
                })
            }
        };
        assert_eq!(actual, case["expected"], "{name}");
        assert_eq!(
            serde_json::to_string(&actual).unwrap(),
            serde_json::to_string(&case["expected"]).unwrap(),
            "{name} key order"
        );
    }
}

#[test]
fn merge_compat_deep_merges_routing_objects() {
    let base = json!({ "a": 1, "openRouterRouting": { "only": ["x"], "order": ["y"] } });
    let over = json!({ "b": 2, "openRouterRouting": { "only": ["z"] }, "chatTemplateKwargs": { "k": true } });
    assert_eq!(
        registry::merge_compat(Some(&base), Some(&over)),
        Some(
            json!({ "a": 1, "openRouterRouting": { "only": ["z"], "order": ["y"] }, "b": 2, "chatTemplateKwargs": { "k": true } })
        )
    );
    assert_eq!(
        registry::merge_compat(Some(&base), None),
        Some(base.clone())
    );
    assert_eq!(registry::merge_compat(None, None), None);
}

#[test]
fn custom_models_replace_in_place_or_append() {
    let base = vec![
        json!({ "provider": "a", "id": "1", "v": 0 }),
        json!({ "provider": "a", "id": "2" }),
    ];
    let custom = [
        json!({ "provider": "a", "id": "1", "v": 1 }),
        json!({ "provider": "b", "id": "1" }),
    ];
    let merged = registry::merge_custom_models(base, &custom);
    assert_eq!(
        merged,
        vec![
            custom[0].clone(),
            json!({ "provider": "a", "id": "2" }),
            custom[1].clone()
        ]
    );
}

#[test]
fn provider_validation_messages_match_pi() {
    let config = |value: Value| value.as_object().unwrap().clone();
    assert_eq!(
        registry::validate_provider_config("p", &config(json!({ "models": [{ "id": "m" }] }))),
        Err("Provider p: \"baseUrl\" is required when defining models.".into())
    );
    assert_eq!(
        registry::validate_provider_config(
            "p",
            &config(json!({ "baseUrl": "u", "models": [{ "id": "m" }] }))
        ),
        Err("Provider p: \"apiKey\" or \"oauth\" is required when defining models.".into())
    );
    assert_eq!(
        registry::validate_provider_config(
            "p",
            &config(json!({ "baseUrl": "u", "apiKey": "k", "models": [{ "id": "m" }] }))
        ),
        Err("Provider p, model m: no \"api\" specified.".into())
    );
    assert_eq!(
        registry::validate_provider_config("p", &config(json!({ "baseUrl": "u" }))),
        Ok(())
    );
}
