//! Pure provider logo resolution and color contracts.

use crate::normalize_provider_logo_key;

fn provider_logo_alias(key: &str) -> Option<&'static str> {
    Some(match key {
        "amazon-bedrock" => "amazon-bedrock",
        "aws-bedrock" => "amazon-bedrock",
        "azure-openai-responses" => "azure",
        "bedrock" => "amazon-bedrock",
        "cloudflare" => "cloudflare-workers-ai",
        "copilot" => "github-copilot",
        "fireworks" => "fireworks-ai",
        "gemini" => "google",
        "github-copilot" => "github-copilot",
        "google" => "google",
        "google-gemini" => "google",
        "hugging-face" => "huggingface",
        "huggingface" => "huggingface",
        "kimi-coding" => "kimi-for-coding",
        "llmstudio" => "lmstudio",
        "lm-studio" => "lmstudio",
        "moonshot" => "moonshotai",
        "open-code" => "opencode",
        "open-code-go" => "opencode-go",
        "openai-codex" => "openai",
        "together" => "togetherai",
        "together-ai" => "togetherai",
        "vercel-ai-gateway" => "vercel",
        "xiaomi-token-plan-ams" => "xiaomi",
        "xiaomi-token-plan-cn" => "xiaomi",
        "xiaomi-token-plan-sgp" => "xiaomi",
        "zai-coding-cn" => "zai-coding-plan",
        "zhipu" => "zhipuai",
        _ => return None,
    })
}

fn provider_logo_color_value(key: &str) -> Option<&'static str> {
    Some(match key {
        "amazon-bedrock" => "#ff9900",
        "modus" => "#863ff5",
        "anthropic" => "#d4a27f",
        "cerebras" => "#f05a28",
        "cloudflare" => "#f38020",
        "cloudflare-ai-gateway" => "#f38020",
        "cloudflare-workers-ai" => "#f38020",
        "deepseek" => "#4d8cff",
        "fireworks-ai" => "#ffb020",
        "google" => "#8ab4f8",
        "groq" => "#ff5a1f",
        "mistral" => "#ff7000",
        "openai" => "#10a37f",
        "openai-codex" => "var(--color-fg)",
        "openrouter" => "#8b8cff",
        "perplexity" => "#20b8cd",
        "vercel" => "var(--color-fg)",
        "xai" => "var(--color-fg)",
        "zai" => "#7dd3fc",
        _ => return None,
    })
}

pub fn resolve_provider_logo(
    available: &[String],
    provider: &str,
    name: Option<&str>,
) -> Option<String> {
    let provider_key = normalize_provider_logo_key(provider);
    let name_key = normalize_provider_logo_key(name.unwrap_or(""));
    let candidates = [
        provider_key.clone(),
        provider_logo_alias(&provider_key).unwrap_or("").to_string(),
        name_key.clone(),
        provider_logo_alias(&name_key).unwrap_or("").to_string(),
    ];
    for candidate in candidates
        .into_iter()
        .filter(|candidate| !candidate.is_empty())
    {
        if available.iter().any(|logo| logo == &candidate) {
            return Some(candidate);
        }
    }
    available
        .iter()
        .any(|logo| logo == "synthetic")
        .then(|| "synthetic".to_string())
}

pub fn provider_logo_fallback_label(provider: &str, name: Option<&str>) -> String {
    let source = name
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| provider.trim());
    source
        .chars()
        .next()
        .unwrap_or_default()
        .to_uppercase()
        .to_string()
}

pub fn hex_luminance(color: &str) -> Option<f64> {
    let raw = color.trim();
    let hex_part = raw.strip_prefix('#')?;
    let expanded = if hex_part.len() == 3 && hex_part.chars().all(|ch| ch.is_ascii_hexdigit()) {
        hex_part
            .chars()
            .map(|ch| format!("{ch}{ch}"))
            .collect::<String>()
    } else {
        hex_part.to_string()
    };
    if expanded.len() != 6 || !expanded.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |offset: usize| {
        let value = u8::from_str_radix(&expanded[offset..offset + 2], 16).ok()? as f64 / 255.0;
        Some(if value <= 0.03928 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        })
    };
    let r = channel(0)?;
    let g = channel(2)?;
    let b = channel(4)?;
    Some(0.2126 * r + 0.7152 * g + 0.0722 * b)
}

pub fn resolve_provider_logo_fill(color: &str) -> String {
    if color.starts_with("var(") || color == "currentColor" {
        return color.to_string();
    }
    if let Some(luminance) = hex_luminance(color) {
        if luminance > 0.85 || luminance < 0.08 {
            return "var(--color-fg)".to_string();
        }
    }
    color.to_string()
}

pub fn provider_logo_color(provider: &str, logo_key: &str) -> String {
    let key = normalize_provider_logo_key(provider);
    let raw = provider_logo_color_value(&key)
        .or_else(|| provider_logo_color_value(logo_key))
        .unwrap_or("currentColor");
    resolve_provider_logo_fill(raw)
}

pub(crate) fn update_action(id: &str, label: &str) -> serde_json::Value {
    serde_json::json!({ "id": id, "label": label })
}
