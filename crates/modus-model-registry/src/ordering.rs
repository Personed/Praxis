/// Legacy paid provider; hidden and never enabled (`REMOVED_PROVIDER_ID`).
pub const REMOVED_PROVIDER_ID: &str = "modus";

pub const DEFAULT_PROVIDER_ORDER: [&str; 19] = [
    "anthropic",
    "openai",
    "google",
    "openrouter",
    "zai",
    "xai",
    "groq",
    "mistral",
    "deepseek",
    "cerebras",
    "together",
    "vercel-ai-gateway",
    "github-copilot",
    "amazon-bedrock",
    "cloudflare-workers-ai",
    "cloudflare-ai-gateway",
    "opencode",
    "opencode-go",
    "subq",
];

/// `providerSortIndex`: position in the default order, unknown providers last.
pub fn provider_sort_index(provider: &str) -> u64 {
    DEFAULT_PROVIDER_ORDER
        .iter()
        .position(|candidate| *candidate == provider)
        .map_or(9_007_199_254_740_991, |index| index as u64)
}

/// `isModelEnabled`: a stored config row with a truthy `enabled`, never for the removed provider.
pub fn is_model_enabled(provider: &str, enabled: Option<i64>) -> bool {
    provider != REMOVED_PROVIDER_ID && enabled.is_some_and(|value| value != 0)
}

/// Whether a provider id names the removed provider (`trim().toLowerCase()`).
pub fn is_removed_provider(provider: &str) -> bool {
    provider.trim().to_lowercase() == REMOVED_PROVIDER_ID
}
