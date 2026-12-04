//! Stable production-intent decision API for SEC-07 `web_fetch` SSRF and
//! streaming limits.
//!
//! Pure input-to-decision functions; the TypeScript web service remains the
//! live enforcement path until Rust wiring replaces it. DNS resolution and the
//! streaming mechanism are I/O and intentionally stay outside this API.

use serde::Serialize;
use std::net::{Ipv4Addr, Ipv6Addr};
use url::Url;

pub const WEB_FETCH_MAX_BYTES: usize = 5 * 1024 * 1024;
pub const WEB_FETCH_MAX_REDIRECTS: u32 = 5;
pub const WEB_FETCH_DEFAULT_TIMEOUT_MS: u32 = 30_000;
pub const WEB_FETCH_MAX_TIMEOUT_MS: u32 = 120_000;
pub const WEB_FETCH_TOOL_OUTPUT_CAP: usize = 60_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebFetchLimits {
    pub max_bytes: usize,
    pub max_redirects: u32,
    pub default_timeout_ms: u32,
    pub max_timeout_ms: u32,
    pub tool_output_cap: usize,
}

pub fn web_fetch_limits() -> WebFetchLimits {
    WebFetchLimits {
        max_bytes: WEB_FETCH_MAX_BYTES,
        max_redirects: WEB_FETCH_MAX_REDIRECTS,
        default_timeout_ms: WEB_FETCH_DEFAULT_TIMEOUT_MS,
        max_timeout_ms: WEB_FETCH_MAX_TIMEOUT_MS,
        tool_output_cap: WEB_FETCH_TOOL_OUTPUT_CAP,
    }
}

fn ipv4_in_cidr(bytes: [u8; 4], base: [u8; 4], prefix: u32) -> bool {
    let bits = u32::from_be_bytes(bytes);
    let base = u32::from_be_bytes(base);
    let mask = if prefix == 0 {
        0
    } else {
        u32::MAX << (32 - prefix)
    };
    bits & mask == base & mask
}

pub fn is_blocked_ipv4(address: Ipv4Addr) -> bool {
    let bytes = address.octets();
    const BLOCKED: &[([u8; 4], u32)] = &[
        ([0, 0, 0, 0], 8),
        ([10, 0, 0, 0], 8),
        ([100, 64, 0, 0], 10),
        ([127, 0, 0, 0], 8),
        ([169, 254, 0, 0], 16),
        ([172, 16, 0, 0], 12),
        ([192, 0, 0, 0], 24),
        ([192, 0, 2, 0], 24),
        ([192, 88, 99, 0], 24),
        ([192, 168, 0, 0], 16),
        ([198, 18, 0, 0], 15),
        ([198, 51, 100, 0], 24),
        ([203, 0, 113, 0], 24),
        ([224, 0, 0, 0], 4),
        ([240, 0, 0, 0], 4),
    ];
    BLOCKED
        .iter()
        .any(|(base, prefix)| ipv4_in_cidr(bytes, *base, *prefix))
}

fn ipv4_from_groups(high: u16, low: u16) -> Ipv4Addr {
    Ipv4Addr::new((high >> 8) as u8, high as u8, (low >> 8) as u8, low as u8)
}

pub fn is_blocked_ipv6(address: Ipv6Addr) -> bool {
    let groups = address.segments();
    if groups.iter().all(|group| *group == 0)
        || groups[..7].iter().all(|group| *group == 0) && groups[7] == 1
    {
        return true;
    }
    let ipv4_mapped = groups[..5].iter().all(|group| *group == 0) && groups[5] == 0xffff;
    let ipv4_compatible = groups[..6].iter().all(|group| *group == 0);
    if ipv4_mapped || ipv4_compatible {
        return is_blocked_ipv4(ipv4_from_groups(groups[6], groups[7]));
    }
    let six_to_four =
        groups[0] == 0x2002 && is_blocked_ipv4(ipv4_from_groups(groups[1], groups[2]));
    let isatap = groups[4] == 0
        && groups[5] == 0x5efe
        && is_blocked_ipv4(ipv4_from_groups(groups[6], groups[7]));
    let nat64 = groups[0] == 0x64 && groups[1] == 0xff9b;
    let discard_only = groups[0] == 0x0100 && groups[1] == 0 && groups[2] == 0 && groups[3] == 0;
    let ietf_protocol_assignments = groups[0] == 0x2001 && groups[1] < 0x0200;
    let unique_local = groups[0] & 0xfe00 == 0xfc00;
    let link_local = groups[0] & 0xffc0 == 0xfe80;
    let multicast = groups[0] & 0xff00 == 0xff00;
    let documentation = groups[0] == 0x2001 && groups[1] == 0x0db8;
    six_to_four
        || isatap
        || nat64
        || discard_only
        || ietf_protocol_assignments
        || unique_local
        || link_local
        || multicast
        || documentation
}

/// Decision for a resolved literal or DNS result. Non-IP input is invalid for
/// this API and fails closed.
pub fn is_blocked_web_address(address: &str) -> bool {
    let normalized = address
        .trim_start_matches('[')
        .trim_end_matches(']')
        .split('%')
        .next()
        .unwrap_or_default();
    if let Ok(ipv4) = normalized.parse::<Ipv4Addr>() {
        return is_blocked_ipv4(ipv4);
    }
    if let Ok(ipv6) = normalized.parse::<Ipv6Addr>() {
        return is_blocked_ipv6(ipv6);
    }
    true
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebFetchUrlDecision {
    pub allowed: bool,
    pub reason: &'static str,
    pub normalized_url: Option<String>,
}

fn deny_url(reason: &'static str) -> WebFetchUrlDecision {
    WebFetchUrlDecision {
        allowed: false,
        reason,
        normalized_url: None,
    }
}

/// Validate one initial or redirect target URL. No network or DNS I/O occurs.
pub fn decide_web_fetch_url(raw_url: &str, base_url: Option<&str>) -> WebFetchUrlDecision {
    let parsed = match base_url {
        Some(base) => Url::parse(base)
            .ok()
            .and_then(|base| base.join(raw_url).ok()),
        None => Url::parse(raw_url).ok(),
    };
    let Some(url) = parsed else {
        return deny_url("invalid-url");
    };
    if url.scheme() != "http" && url.scheme() != "https" {
        return deny_url("scheme-not-http-https");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return deny_url("credentials-in-url");
    }
    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
        return deny_url("missing-host");
    };
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return deny_url("local-hostname");
    }
    let literal_host = host.trim_start_matches('[').trim_end_matches(']');
    if literal_host.parse::<Ipv4Addr>().is_ok() || literal_host.parse::<Ipv6Addr>().is_ok() {
        if is_blocked_web_address(literal_host) {
            return deny_url("non-public-literal-ip");
        }
    }
    WebFetchUrlDecision {
        allowed: true,
        reason: "public-http-url",
        normalized_url: Some(url.to_string()),
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "action", rename_all = "kebab-case")]
pub enum WebFetchResolutionDecision {
    UseAll,
    Blocked { address: String },
    Empty,
    Invalid,
}

/// Decide whether every resolved address is public. The caller supplies DNS
/// results; this function performs no lookup and therefore remains pure.
pub fn decide_web_fetch_resolution(addresses: &[String]) -> WebFetchResolutionDecision {
    if addresses.is_empty() {
        return WebFetchResolutionDecision::Empty;
    }
    for address in addresses {
        if address.parse::<Ipv4Addr>().is_err() && address.parse::<Ipv6Addr>().is_err() {
            return WebFetchResolutionDecision::Invalid;
        }
        if is_blocked_web_address(address) {
            return WebFetchResolutionDecision::Blocked {
                address: address.clone(),
            };
        }
    }
    WebFetchResolutionDecision::UseAll
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "action", rename_all = "kebab-case")]
pub enum WebFetchRedirectDecision {
    NotRedirect,
    Follow { url: String },
    Deny { reason: &'static str },
}

/// Redirect target and budget decision. `redirect_count` is the number of
/// redirects already consumed before this response.
pub fn decide_web_fetch_redirect(
    status_code: u16,
    location: Option<&str>,
    current_url: &str,
    redirect_count: u32,
) -> WebFetchRedirectDecision {
    if ![301, 302, 303, 307, 308].contains(&status_code) {
        return WebFetchRedirectDecision::NotRedirect;
    }
    let Some(location) = location.filter(|location| !location.is_empty()) else {
        return WebFetchRedirectDecision::NotRedirect;
    };
    if redirect_count >= WEB_FETCH_MAX_REDIRECTS {
        return WebFetchRedirectDecision::Deny {
            reason: "redirect-limit-exceeded",
        };
    }
    let target = decide_web_fetch_url(location, Some(current_url));
    if !target.allowed {
        return WebFetchRedirectDecision::Deny {
            reason: target.reason,
        };
    }
    WebFetchRedirectDecision::Follow {
        url: target.normalized_url.unwrap_or_default(),
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebFetchReadDecision {
    pub action: &'static str,
    pub accepted_bytes: usize,
    pub truncated: bool,
}

/// Contract for one decoded body chunk. The actual stream destruction is the
/// future enforcement mechanism; this pure decision is the stable limit logic
/// that mechanism must implement.
pub fn decide_web_fetch_read(
    consumed_bytes: usize,
    chunk_bytes: usize,
    limit_bytes: usize,
) -> WebFetchReadDecision {
    if consumed_bytes >= limit_bytes {
        return WebFetchReadDecision {
            action: "stop",
            accepted_bytes: 0,
            truncated: true,
        };
    }
    if consumed_bytes.saturating_add(chunk_bytes) <= limit_bytes {
        return WebFetchReadDecision {
            action: "accept",
            accepted_bytes: chunk_bytes,
            truncated: false,
        };
    }
    WebFetchReadDecision {
        action: "truncate-and-stop",
        accepted_bytes: limit_bytes - consumed_bytes,
        truncated: true,
    }
}
