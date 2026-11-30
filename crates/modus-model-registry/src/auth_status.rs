//! Environment-variable part of provider auth status (`findEnvKeys` in pi-ai `env-api-keys.ts`,
//! `AuthStorage.getAuthStatus` in pi-coding-agent). The environment is passed in, so results are
//! deterministic. The Vertex ADC file check is passed in as a boolean. Also `auth.json` reads
//! (`AuthStorage.reload`/`get`/`getProviderEnv`/`hasAuth`); OAuth token refresh and every
//! `auth.json` writer stay in Node.

use serde_json::{Map, Value, json};

use crate::config_value::{Env, resolve_env};

/// `getApiKeyEnvVars`: env vars that hold an API key for a provider, in precedence order.
pub fn api_key_env_vars(provider: &str) -> Option<&'static [&'static str]> {
    let vars: &[&str] = match provider {
        "github-copilot" => &["COPILOT_GITHUB_TOKEN"],
        "anthropic" => &["ANTHROPIC_OAUTH_TOKEN", "ANTHROPIC_API_KEY"],
        "ant-ling" => &["ANT_LING_API_KEY"],
        "openai" => &["OPENAI_API_KEY"],
        "azure-openai-responses" => &["AZURE_OPENAI_API_KEY"],
        "nvidia" => &["NVIDIA_API_KEY"],
        "deepseek" => &["DEEPSEEK_API_KEY"],
        "google" => &["GEMINI_API_KEY"],
        "google-vertex" => &["GOOGLE_CLOUD_API_KEY"],
        "groq" => &["GROQ_API_KEY"],
        "cerebras" => &["CEREBRAS_API_KEY"],
        "xai" => &["XAI_API_KEY"],
        "openrouter" => &["OPENROUTER_API_KEY"],
        "vercel-ai-gateway" => &["AI_GATEWAY_API_KEY"],
        "zai" => &["ZAI_API_KEY"],
        "zai-coding-cn" => &["ZAI_CODING_CN_API_KEY"],
        "mistral" => &["MISTRAL_API_KEY"],
        "minimax" => &["MINIMAX_API_KEY"],
        "minimax-cn" => &["MINIMAX_CN_API_KEY"],
        "moonshotai" | "moonshotai-cn" => &["MOONSHOT_API_KEY"],
        "huggingface" => &["HF_TOKEN"],
        "fireworks" => &["FIREWORKS_API_KEY"],
        "together" => &["TOGETHER_API_KEY"],
        "opencode" | "opencode-go" => &["OPENCODE_API_KEY"],
        "kimi-coding" => &["KIMI_API_KEY"],
        "cloudflare-workers-ai" | "cloudflare-ai-gateway" => &["CLOUDFLARE_API_KEY"],
        "xiaomi" => &["XIAOMI_API_KEY"],
        "xiaomi-token-plan-cn" => &["XIAOMI_TOKEN_PLAN_CN_API_KEY"],
        "xiaomi-token-plan-ams" => &["XIAOMI_TOKEN_PLAN_AMS_API_KEY"],
        "xiaomi-token-plan-sgp" => &["XIAOMI_TOKEN_PLAN_SGP_API_KEY"],
        _ => return None,
    };
    Some(vars)
}

/// `findEnvKeys`: configured key variables (non-empty values) in precedence order.
pub fn find_env_keys(
    provider: &str,
    env: impl Fn(&str) -> Option<String>,
) -> Option<Vec<&'static str>> {
    let found: Vec<&str> = api_key_env_vars(provider)?
        .iter()
        .copied()
        .filter(|name| env(name).is_some_and(|value| !value.is_empty()))
        .collect();
    (!found.is_empty()).then_some(found)
}

/// `AuthStorage.getAuthStatus`: stored credential, then runtime `--api-key`, then environment.
pub fn auth_storage_status(
    provider: &str,
    has_stored_credential: bool,
    has_runtime_override: bool,
    env: impl Fn(&str) -> Option<String>,
) -> Value {
    if has_stored_credential {
        return json!({ "configured": true, "source": "stored" });
    }
    if has_runtime_override {
        return json!({ "configured": false, "source": "runtime", "label": "--api-key" });
    }
    match find_env_keys(provider, env) {
        Some(keys) => json!({ "configured": false, "source": "environment", "label": keys[0] }),
        None => json!({ "configured": false }),
    }
}

/// `AuthStorage.reload` parsing of `auth.json`: missing or empty content is `{}`.
pub fn parse_auth_json(content: Option<&str>) -> Result<Map<String, Value>, String> {
    match content.filter(|content| !content.is_empty()) {
        None => Ok(Map::new()),
        Some(content) => match serde_json::from_str(content) {
            Ok(Value::Object(data)) => Ok(data),
            Ok(_) => Err("auth.json must contain a JSON object".to_string()),
            Err(error) => Err(error.to_string()),
        },
    }
}

/// `AuthStorage.get`: the stored credential, `None` for missing or `null` entries.
pub fn stored_credential<'a>(auth: &'a Map<String, Value>, provider: &str) -> Option<&'a Value> {
    auth.get(provider).filter(|value| !value.is_null())
}

/// `AuthStorage.getProviderEnv`: `env` of an `api_key` credential.
pub fn provider_env(auth: &Map<String, Value>, provider: &str) -> Option<Map<String, Value>> {
    let credential = stored_credential(auth, provider)?;
    if credential.get("type").and_then(Value::as_str) != Some("api_key") {
        return None;
    }
    credential
        .get("env")
        .filter(|env| crate::registry::truthy(Some(env)))
        .and_then(Value::as_object)
        .cloned()
}

/// `getEnvApiKey(provider, env)` returning a value. `vertex_adc_credentials` is the filesystem
/// check `hasVertexAdcCredentials` performs (explicit or default ADC file exists).
pub fn env_api_key_configured(
    provider: &str,
    provider_env: Option<&Map<String, Value>>,
    env: Env,
    vertex_adc_credentials: bool,
) -> bool {
    let value = |name: &str| resolve_env(name, provider_env, env);
    if find_env_keys(provider, value).is_some() {
        return true;
    }
    let set = |name: &str| value(name).is_some();
    match provider {
        "google-vertex" => {
            vertex_adc_credentials
                && (set("GOOGLE_CLOUD_PROJECT") || set("GCLOUD_PROJECT"))
                && set("GOOGLE_CLOUD_LOCATION")
        }
        "amazon-bedrock" => {
            set("AWS_PROFILE")
                || (set("AWS_ACCESS_KEY_ID") && set("AWS_SECRET_ACCESS_KEY"))
                || set("AWS_BEARER_TOKEN_BEDROCK")
                || set("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI")
                || set("AWS_CONTAINER_CREDENTIALS_FULL_URI")
                || set("AWS_WEB_IDENTITY_TOKEN_FILE")
        }
        _ => false,
    }
}

/// `AuthStorage.hasAuth`: runtime override, stored credential, then environment.
pub fn has_auth(
    provider: &str,
    auth: &Map<String, Value>,
    has_runtime_override: bool,
    env: Env,
    vertex_adc_credentials: bool,
) -> bool {
    has_runtime_override
        || crate::registry::truthy(auth.get(provider))
        || env_api_key_configured(provider, None, env, vertex_adc_credentials)
}
