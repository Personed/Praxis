//! IO-free OAuth/credential transformations for model providers.
//!
//! Network calls, sign-in/refresh lifecycles, probes, IPC and credential-file writers remain in
//! TypeScript. Inputs are explicit payload/content values plus `now`; outputs are deterministic.

use serde_json::{Map, Value, json};

fn finite_number(value: f64) -> Value {
    crate::js_number(value)
}

fn js_trim(value: &str) -> &str {
    value.trim_matches(|c: char| {
        matches!(
            c,
            '\t' | '\n'
                | '\u{000B}'
                | '\u{000C}'
                | '\r'
                | ' '
                | '\u{00A0}'
                | '\u{1680}'
                | '\u{2000}'
                ..='\u{200A}'
                    | '\u{2028}'
                    | '\u{2029}'
                    | '\u{202F}'
                    | '\u{205F}'
                    | '\u{3000}'
                    | '\u{FEFF}'
        )
    })
}

fn js_numeric(value: Option<&Value>) -> f64 {
    match value {
        None | Some(Value::Null) => 3600.0,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::Bool(b)) => i32::from(*b) as f64,
        Some(Value::String(s)) => js_numeric_string(js_trim(s)),
        Some(_) => f64::NAN,
    }
}

fn unsigned_radix_number(rest: &str, radix: u32) -> f64 {
    if rest.is_empty() || !rest.chars().all(|c| c.is_digit(radix)) {
        return f64::NAN;
    }
    rest.chars().fold(0.0, |acc, c| {
        acc * radix as f64 + c.to_digit(radix).unwrap() as f64
    })
}

fn valid_js_decimal(value: &str) -> bool {
    let exponent_split = value.find(['e', 'E']);
    let (mantissa, exponent) = match exponent_split {
        Some(index) => (&value[..index], Some(&value[index + 1..])),
        None => (value, None),
    };
    if let Some(exponent) = exponent {
        let digits = exponent.strip_prefix(['+', '-']).unwrap_or(exponent);
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }
    let mut digits = 0usize;
    let mut dots = 0usize;
    for b in mantissa.bytes() {
        if b.is_ascii_digit() {
            digits += 1;
        } else if b == b'.' {
            dots += 1;
        } else {
            return false;
        }
    }
    digits > 0 && dots <= 1
}

fn js_numeric_string(trimmed: &str) -> f64 {
    if trimmed.is_empty() {
        return 0.0;
    }
    let (signed, negative, unsigned) = match trimmed.as_bytes()[0] {
        b'+' => (true, false, &trimmed[1..]),
        b'-' => (true, true, &trimmed[1..]),
        _ => (false, false, trimmed),
    };
    if unsigned == "Infinity" {
        return if negative {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    if unsigned.starts_with("0x") || unsigned.starts_with("0X") {
        if signed {
            return f64::NAN;
        }
        return unsigned_radix_number(&unsigned[2..], 16);
    }
    if unsigned.starts_with("0b") || unsigned.starts_with("0B") {
        if signed {
            return f64::NAN;
        }
        return unsigned_radix_number(&unsigned[2..], 2);
    }
    if unsigned.starts_with("0o") || unsigned.starts_with("0O") {
        if signed {
            return f64::NAN;
        }
        return unsigned_radix_number(&unsigned[2..], 8);
    }
    if unsigned == "NaN" {
        return f64::NAN;
    }
    if !valid_js_decimal(unsigned) {
        return f64::NAN;
    }
    let parsed = unsigned.parse::<f64>().unwrap_or(f64::NAN);
    if negative { -parsed } else { parsed }
}

/// Standard base64url encoding without padding, used for OAuth state/PKCE verifier material.
pub fn base64url(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = u32::from(*chunk.get(1).unwrap_or(&0));
        let b2 = u32::from(*chunk.get(2).unwrap_or(&0));
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(n >> 6) as usize & 63] as char);
        }
        if chunk.len() > 2 {
            out.push(TABLE[n as usize & 63] as char);
        }
    }
    out
}

fn js_string_conversion(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        Value::Bool(value) => value.to_string(),
        Value::Number(value) => crate::js_number_string(value.as_f64().unwrap_or(f64::NAN)),
        Value::String(value) => value.clone(),
        Value::Array(values) => values
            .iter()
            .map(|value| match value {
                Value::Null => String::new(),
                other => js_string_conversion(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_owned(),
    }
}

/// Classification of an OAuth error payload/status without exposing secret material.
pub fn oauth_error(payload: Option<&Map<String, Value>>, status: u64) -> Value {
    let error = payload
        .and_then(|payload| payload.get("error"))
        .map(|value| match value {
            Value::String(s) => s.clone(),
            other => js_string_conversion(other),
        })
        .unwrap_or_default();
    let permanent = error == "invalid_grant";
    json!({
        "message": if permanent {
            "Antigravity credentials were revoked".to_owned()
        } else {
            format!("Antigravity OAuth request failed ({status})")
        },
        "status": status,
        "code": if error.is_empty() { Value::Null } else { Value::String(error) },
        "permanent": permanent,
    })
}

/// Normalizes the token JSON after a successful OAuth token endpoint response.
/// `fallback_refresh_token` and `current_refresh_token` mirror the exchange fallback chain.
pub fn parse_token_response(
    payload: &Map<String, Value>,
    now: f64,
    fallback_refresh_token: Option<&str>,
    current_refresh_token: Option<&str>,
) -> Result<Map<String, Value>, String> {
    let access = payload
        .get("access_token")
        .and_then(Value::as_str)
        .unwrap_or("");
    let refresh = payload
        .get("refresh_token")
        .and_then(Value::as_str)
        .or(fallback_refresh_token)
        .or(current_refresh_token)
        .unwrap_or("");
    if access.is_empty() || refresh.is_empty() {
        return Err("Antigravity token response was incomplete".to_owned());
    }
    let expires_at = now + js_numeric(payload.get("expires_in")) * 1000.0;
    let mut out = Map::new();
    out.insert("accessToken".to_owned(), access.into());
    out.insert("refreshToken".to_owned(), refresh.into());
    out.insert("expiresAt".to_owned(), finite_number(expires_at));
    Ok(out)
}

/// Extracts `cloudaicompanionProject` as either a non-empty string or object with non-empty `id`.
pub fn project_id(payload: &Map<String, Value>) -> Value {
    let Some(candidate) = payload.get("cloudaicompanionProject") else {
        return Value::Null;
    };
    if let Some(value) = candidate
        .as_str()
        .filter(|value| !js_trim(value).is_empty())
    {
        return value.into();
    }
    candidate
        .as_object()
        .and_then(|object| object.get("id"))
        .and_then(Value::as_str)
        .filter(|value| !js_trim(value).is_empty())
        .map_or(Value::Null, Into::into)
}

/// Pi `OAuthCredentials` projection; `projectId` is included only when truthy.
pub fn pi_credentials(tokens: &Map<String, Value>, project: Option<&str>) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert(
        "access".to_owned(),
        tokens.get("accessToken").cloned().unwrap_or(Value::Null),
    );
    out.insert(
        "refresh".to_owned(),
        tokens.get("refreshToken").cloned().unwrap_or(Value::Null),
    );
    out.insert(
        "expires".to_owned(),
        tokens.get("expiresAt").cloned().unwrap_or(Value::Null),
    );
    if let Some(project) = project.filter(|project| !project.is_empty()) {
        out.insert("projectId".to_owned(), project.into());
    }
    out
}

fn string_project(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::to_owned)
}

fn js_strict_equal(left: Option<&Value>, right: Option<&Value>) -> bool {
    match (left, right) {
        (Some(Value::Number(a)), Some(Value::Number(b))) => match (a.as_f64(), b.as_f64()) {
            (Some(a), Some(b)) => a == b,
            _ => false,
        },
        _ => left == right,
    }
}

/// Pi auth resolution's expiry/refresh decision with explicit time: non-OAuth credentials are
/// ignored, unexpired credentials are valid, and expiry exactly at `now` requires refresh.
pub fn oauth_refresh_decision(
    credential_type: Option<&str>,
    expires: f64,
    now: f64,
) -> &'static str {
    if credential_type != Some("oauth") {
        return "not-oauth";
    }
    if now < expires { "valid" } else { "refresh" }
}

/// Refresh-race decision: whether the rejected/supplied credential exactly matches current state.
pub fn credentials_match(
    current: Option<&Map<String, Value>>,
    supplied: &Map<String, Value>,
    current_project: Option<&str>,
    supplied_project: Option<&str>,
) -> bool {
    let Some(current) = current else {
        return false;
    };
    js_strict_equal(current.get("accessToken"), supplied.get("accessToken"))
        && js_strict_equal(current.get("refreshToken"), supplied.get("refreshToken"))
        && js_strict_equal(current.get("expiresAt"), supplied.get("expiresAt"))
        && current_project == supplied_project
}

/// Normalizes a stored/rejected credential into the fields used by refresh-race comparisons.
pub fn supplied_token_set(credential: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert(
        "accessToken".to_owned(),
        credential.get("access").cloned().unwrap_or(Value::Null),
    );
    out.insert(
        "refreshToken".to_owned(),
        credential.get("refresh").cloned().unwrap_or(Value::Null),
    );
    out.insert(
        "expiresAt".to_owned(),
        credential.get("expires").cloned().unwrap_or(Value::Null),
    );
    out
}

/// `removeRejectedAntigravityCredential` as data: remove only if the stored OAuth credential is
/// byte-for-byte the rejected tuple. Returns `{data, changed, next}`; `next` has no trailing newline.
pub fn remove_rejected_credential_data(
    content: Option<&str>,
    rejected: &Map<String, Value>,
) -> Value {
    let parsed: Value = content
        .filter(|content| !content.is_empty())
        .and_then(|content| serde_json::from_str(content).ok())
        .unwrap_or_else(|| json!({}));
    let Some(current) = parsed.as_object() else {
        return json!({"data":{},"changed":false,"next":Value::Null});
    };
    let mut next = current.clone();
    let unchanged =
        |data: &Map<String, Value>| json!({"data":data,"changed":false,"next":Value::Null});
    let Some(stored) = current.get("antigravity").and_then(Value::as_object) else {
        return unchanged(current);
    };
    let stored_project = string_project(stored.get("projectId"));
    let rejected_project = string_project(rejected.get("projectId"));
    let matches = stored.get("type").and_then(Value::as_str) == Some("oauth")
        && js_strict_equal(stored.get("access"), rejected.get("access"))
        && js_strict_equal(stored.get("refresh"), rejected.get("refresh"))
        && js_strict_equal(stored.get("expires"), rejected.get("expires"))
        && stored_project == rejected_project;
    if !matches {
        return unchanged(current);
    }
    next.shift_remove("antigravity");
    let serialized = serde_json::to_string_pretty(&Value::Object(next.clone())).unwrap();
    json!({"data":next,"changed":true,"next":serialized})
}

/// `CredentialGuard.isSensitiveEnvKey`: exact-name prefixes plus credential keywords after
/// JavaScript-style uppercase normalization.
pub fn is_sensitive_env_key(key: &str) -> bool {
    let upper = key.to_uppercase();
    const PREFIXES: [&str; 10] = [
        "AWS_",
        "GITHUB_",
        "GH_",
        "OPENAI_",
        "ANTHROPIC_",
        "GOOGLE_",
        "AZURE_",
        "SSH_",
        "SSL_",
        "MODUS_SECRET_",
    ];
    const KEYWORDS: [&str; 11] = [
        "KEY",
        "TOKEN",
        "SECRET",
        "PASSWORD",
        "AUTH",
        "PRIVATE",
        "CREDENTIAL",
        "SALT",
        "SIGNATURE",
        "API_KEY",
        "BEARER",
    ];
    PREFIXES.iter().any(|prefix| upper.starts_with(prefix))
        || KEYWORDS.iter().any(|keyword| upper.contains(keyword))
}

/// `CredentialGuard.filterEnv`: drops undefined values in JS before inclusion; JSON fixtures use null as an ordinary
/// value. Sensitive keys are dropped unless exact-name allowlisted. Object insertion order is preserved.
pub fn filter_env(input: &Map<String, Value>, allowed_keys: &[&str]) -> Map<String, Value> {
    let mut out = Map::new();
    for (key, value) in input {
        if allowed_keys.contains(&key.as_str()) || !is_sensitive_env_key(key) {
            out.insert(key.clone(), value.clone());
        }
    }
    out
}

/// `CredentialGuard.maskSecret`: short/empty secrets are fully masked; longer values keep three
/// leading and trailing characters.
pub fn mask_secret(value: &str) -> String {
    let units: Vec<u16> = value.encode_utf16().collect();
    if units.len() <= 6 {
        return "******".to_owned();
    }
    let prefix = String::from_utf16_lossy(&units[..3]);
    let suffix = String::from_utf16_lossy(&units[units.len() - 3..]);
    format!("{prefix}...{suffix}")
}
