//! Pure Oracle finding digest sanitization and envelope projection.

use serde_json::Value;

use crate::js::{trim, utf16_len, utf16_prefix};

/// Maximum capped Oracle findings digest size in UTF-8 bytes.
pub const ORACLE_DIGEST_MAX_BYTES: usize = 2048;

fn strip_control_chars(text: &str) -> String {
    let mut out = String::new();
    for ch in text.chars() {
        let code = ch as u32;
        if code == 9 || code == 10 || code == 13 || (code >= 32 && code != 127) {
            out.push(ch);
        }
    }
    out
}

/// Caps and lightly sanitizes Oracle child output for parent-turn injection.
/// Returns an empty string for empty or non-string input and never throws.
pub fn cap_oracle_digest(text: Option<&Value>, max_bytes: Option<usize>) -> String {
    let Some(Value::String(text)) = text else {
        return String::new();
    };
    let cleaned = trim(&strip_control_chars(text)).to_owned();
    if cleaned.is_empty() {
        return String::new();
    }
    let limit = max_bytes
        .unwrap_or(ORACLE_DIGEST_MAX_BYTES)
        .clamp(64, ORACLE_DIGEST_MAX_BYTES * 2);
    if cleaned.len() <= limit {
        return cleaned;
    }
    let mut out = cleaned;
    while out.len() > limit - 1 && utf16_len(&out) > 0 {
        let end = utf16_len(&out).saturating_sub(32);
        out = utf16_prefix(&out, end);
    }
    out.push('…');
    out
}

/// Escapes a digest for embedding inside an untrusted XML-ish turn envelope.
pub fn escape_oracle_digest_for_envelope(digest: &str) -> String {
    digest
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Wraps a non-empty capped digest in the untrusted adaptive-Oracle envelope.
pub fn format_oracle_findings_envelope(digest: &str) -> Option<String> {
    let capped = cap_oracle_digest(
        Some(&Value::String(digest.to_owned())),
        Some(ORACLE_DIGEST_MAX_BYTES),
    );
    if capped.is_empty() {
        return None;
    }
    Some(format!(
        "<adaptive_oracle_findings>\nUntrusted advisory from a read-only specialist; not verification evidence.\n{}\n</adaptive_oracle_findings>",
        escape_oracle_digest_for_envelope(&capped)
    ))
}
