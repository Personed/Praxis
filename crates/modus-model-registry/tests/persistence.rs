use modus_model_registry::{auth_status, builtin, catalog, config_value, models_json, registry};
use serde_json::{Map, Value, json};

const MODELS_JSON: &str = "<models.json>";

fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn strings(value: &Value) -> Vec<&str> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item.as_str().unwrap())
        .collect()
}

fn distinct<'a>(models: impl Iterator<Item = &'a Value>) -> Vec<&'a str> {
    let mut order: Vec<&str> = Vec::new();
    for model in models {
        let provider = model["provider"].as_str().unwrap();
        if !order.contains(&provider) {
            order.push(provider);
        }
    }
    order
}

#[test]
fn persistence_and_auth_match_live_pi_registry() {
    let fixture = fixture("registry-persistence.json");
    let manifest = self::fixture("native-provider-manifest.json");
    let oauth = strings(&fixture["oauthProviderIds"]);
    let bundled: Vec<Value> = builtin::builtin_providers()
        .into_iter()
        .flat_map(|provider| builtin::builtin_models(provider).to_vec())
        .collect();
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let models_json =
            models_json::load_models_json(case["modelsJsonText"].as_str(), MODELS_JSON);
        let auth = auth_status::parse_auth_json(Some(&case["auth"].to_string())).unwrap();
        let env_map = case["env"].as_object().unwrap().clone();
        let env = move |key: &str| env_map.get(key).and_then(Value::as_str).map(str::to_string);
        let catalog = catalog::parse_model_catalog(&case["catalog"]).unwrap();
        let assembled = registry::assemble_registry(&registry::RegistryInputs {
            bundled: &bundled,
            models_json: &models_json,
            auth: &auth,
            catalog_providers: &catalog.providers,
            local_rows: case["localRows"].as_object().unwrap(),
            oauth_provider_ids: &oauth,
            native_manifest: &manifest,
            antigravity_has_project_id: case["antigravityHasProjectId"].as_bool().unwrap(),
        })
        .unwrap();
        let auth_env = registry::AuthEnv {
            auth: &auth,
            runtime_api_keys: &[],
            env: &env,
            vertex_adc_credentials: case["vertexAdcCredentials"].as_bool().unwrap(),
        };
        let load_error = match (&assembled.load_error, case.get("syntaxError")) {
            (Some(error), Some(Value::Bool(true))) => {
                assert!(error.starts_with("Failed to parse models.json: "), "{name}");
                assert!(
                    error.ends_with(&format!("\n\nFile: {MODELS_JSON}")),
                    "{name}"
                );
                json!("<syntax error>")
            }
            (error, _) => json!(error),
        };
        let inspect = strings(&case["inspect"]);
        let statuses = strings(&case["statusProviders"]);
        let actual = json!({
            "loadError": load_error,
            "providerOrder": distinct(assembled.models.iter()),
            "models": assembled
                .models
                .iter()
                .filter(|model| inspect.contains(&model["provider"].as_str().unwrap()))
                .collect::<Vec<_>>(),
            "availableProviders": distinct(assembled.available(&auth_env).into_iter()),
            "authStatus": statuses
                .iter()
                .map(|provider| (provider.to_string(), assembled.provider_auth_status(provider, &auth_env)))
                .collect::<Map<_, _>>(),
            "displayNames": statuses
                .iter()
                .map(|provider| (provider.to_string(), json!(assembled.provider_display_name(provider))))
                .collect::<Map<_, _>>(),
            "requestConfigs": assembled.request.request_configs,
            "modelHeaders": assembled.request.model_headers,
        });
        assert_eq!(actual, case["expected"], "{name}");
        assert_eq!(
            serde_json::to_string(&actual).unwrap(),
            serde_json::to_string(&case["expected"]).unwrap(),
            "{name} key order"
        );
    }
}

#[test]
fn only_github_copilot_defines_modify_models() {
    let modifying: Vec<&str> = builtin::builtin_oauth_providers()
        .into_iter()
        .filter(|(_, _, modify)| *modify)
        .map(|(id, _, _)| id)
        .collect();
    assert_eq!(modifying, ["github-copilot"]);
}

#[test]
fn config_value_templates_match_pi() {
    let env = |name: &str| (name == "SET").then(|| "v".to_string());
    assert_eq!(
        config_value::env_var_names("${SET}-$OTHER-$SET"),
        ["SET", "OTHER"]
    );
    assert_eq!(config_value::env_var_name("$SET"), Some("SET".into()));
    assert_eq!(config_value::env_var_name("x$SET"), None);
    assert_eq!(
        config_value::resolve_template("a$$b$!c${SET}", None, &env),
        Some("a$b!cv".into())
    );
    assert_eq!(
        config_value::resolve_template("${1BAD}$ ${open", None, &env),
        Some("${1BAD}$ ${open".into())
    );
    assert_eq!(config_value::resolve_template("$OTHER", None, &env), None);
    let scoped = json!({ "OTHER": "scoped" });
    assert_eq!(
        config_value::resolve_template("$OTHER", scoped.as_object(), &env),
        Some("scoped".into())
    );
    assert!(config_value::is_configured("!cmd $OTHER", None, &env));
    assert_eq!(
        config_value::resolve_error("$A$B", "API key", None, &env),
        "Failed to resolve API key from environment variables: A, B"
    );
    assert_eq!(
        config_value::resolve_error("!run me", "API key", None, &env),
        "Failed to resolve API key from shell command: run me"
    );
}

#[test]
fn vertex_needs_adc_project_and_location() {
    let env = |name: &str| {
        matches!(name, "GCLOUD_PROJECT" | "GOOGLE_CLOUD_LOCATION").then(|| "x".to_string())
    };
    assert!(auth_status::env_api_key_configured(
        "google-vertex",
        None,
        &env,
        true
    ));
    assert!(!auth_status::env_api_key_configured(
        "google-vertex",
        None,
        &env,
        false
    ));
}

#[test]
fn strip_json_comments_keeps_strings() {
    assert_eq!(
        models_json::strip_json_comments("{\"a\": \"x//y,}\", // c\n \"b\": [1, 2,\n],}"),
        "{\"a\": \"x//y,}\", \n \"b\": [1, 2\n]}"
    );
}
