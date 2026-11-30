use std::collections::HashMap;

use modus_model_registry::{auth_status, builtin, catalog};
use serde_json::{Value, json};

#[test]
fn builtin_snapshot_has_pi_shape() {
    let providers = builtin::builtin_providers();
    assert!(!builtin::pi_ai_version().is_empty());
    assert!(providers.contains(&"anthropic") && providers.contains(&"openai"));
    for provider in &providers {
        let models = builtin::builtin_models(provider);
        assert!(!models.is_empty(), "{provider}");
        for model in models {
            assert_eq!(model["provider"], Value::from(*provider));
            assert!(model["id"].as_str().is_some_and(|id| !id.is_empty()));
        }
    }
    assert!(builtin::builtin_models("unknown").is_empty());
    let first = &builtin::builtin_models("anthropic")[0];
    let id = first["id"].as_str().unwrap();
    assert_eq!(builtin::builtin_model("anthropic", id), Some(first));
    assert!(builtin::supported_apis().contains(&"anthropic-messages"));
    assert_eq!(
        builtin::builtin_provider_display_name("google"),
        Some("Google Gemini")
    );
    assert_eq!(builtin::builtin_provider_display_name("unknown"), None);
}

#[test]
fn builtin_models_validate_as_catalog_entries() {
    let mut providers = serde_json::Map::new();
    for provider in builtin::builtin_providers() {
        providers.insert(
            provider.to_string(),
            Value::from(builtin::builtin_models(provider).to_vec()),
        );
    }
    let document = json!({
      "schemaVersion": 2,
      "generatedAt": "2026-01-01T00:00:00Z",
      "piVersion": builtin::pi_ai_version(),
      "providers": providers,
    });
    catalog::parse_model_catalog(&document).unwrap();
}

#[test]
fn auth_storage_status_matches_pi_precedence() {
    let env: HashMap<&str, &str> =
        HashMap::from([("ANTHROPIC_API_KEY", "k"), ("OPENAI_API_KEY", "")]);
    let lookup = |name: &str| env.get(name).map(|value| value.to_string());
    assert_eq!(
        auth_status::auth_storage_status("anthropic", true, true, lookup),
        json!({ "configured": true, "source": "stored" })
    );
    assert_eq!(
        auth_status::auth_storage_status("anthropic", false, true, lookup),
        json!({ "configured": false, "source": "runtime", "label": "--api-key" })
    );
    assert_eq!(
        auth_status::auth_storage_status("anthropic", false, false, lookup),
        json!({ "configured": false, "source": "environment", "label": "ANTHROPIC_API_KEY" })
    );
    assert_eq!(
        auth_status::auth_storage_status("openai", false, false, lookup),
        json!({ "configured": false })
    );
    assert_eq!(
        auth_status::auth_storage_status("custom", false, false, lookup),
        json!({ "configured": false })
    );
    let both = |name: &str| Some(format!("{name}-value"));
    assert_eq!(
        auth_status::find_env_keys("anthropic", both),
        Some(vec!["ANTHROPIC_OAUTH_TOKEN", "ANTHROPIC_API_KEY"])
    );
}

#[test]
fn every_builtin_provider_with_env_keys_is_known() {
    let fixture = format!(
        "{}/tests/fixtures/env-api-key-vars.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let expected: Value = serde_json::from_str(&std::fs::read_to_string(fixture).unwrap()).unwrap();
    for provider in builtin::builtin_providers() {
        let actual = auth_status::api_key_env_vars(provider).map(|vars| vars.to_vec());
        let expected = expected
            .get(provider)
            .and_then(Value::as_array)
            .map(|vars| {
                vars.iter()
                    .map(|name| name.as_str().unwrap())
                    .collect::<Vec<_>>()
            });
        assert_eq!(actual, expected, "{provider}");
    }
}
