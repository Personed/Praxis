//! Environment-variable part of provider auth status (`findEnvKeys` in pi-ai `env-api-keys.ts`,
//! `AuthStorage.getAuthStatus` in pi-coding-agent). The environment is passed in, so results are
//! deterministic. Not covered: Vertex ADC / Bedrock credential-chain detection (filesystem and
//! multi-variable checks in `getEnvApiKey`) and `models.json` command/template API keys.

use serde_json::{Value, json};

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
