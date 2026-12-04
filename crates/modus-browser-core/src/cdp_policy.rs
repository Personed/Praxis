//! Stable production-intent decision API for SEC-03 raw CDP admission.
//!
//! Pure input-to-decision functions; the TypeScript CDP bridge remains the live
//! enforcement path until the Rust browser plugin is wired. Unknown domains and
//! methods fail closed.

use serde::Serialize;

use crate::security::is_navigable_url;

const CATALOG_JSON: &str =
    include_str!("../../../apps/desktop/src/main/browser/cdp/cdp-method-catalog.json");

fn catalogued_methods() -> &'static std::collections::HashSet<String> {
    static METHODS: std::sync::OnceLock<std::collections::HashSet<String>> =
        std::sync::OnceLock::new();
    METHODS.get_or_init(|| {
        serde_json::from_str::<serde_json::Value>(CATALOG_JSON)
            .expect("embedded CDP method catalog must be valid JSON")["methods"]
            .as_array()
            .expect("embedded CDP method catalog methods must be an array")
            .iter()
            .filter_map(serde_json::Value::as_str)
            .map(str::to_owned)
            .collect()
    })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpDecision {
    pub allowed: bool,
    pub reason: &'static str,
    pub read_only: bool,
}

fn allow(read_only: bool) -> CdpDecision {
    CdpDecision {
        allowed: true,
        reason: "within-page-automation-contract",
        read_only,
    }
}

fn deny(reason: &'static str, read_only: bool) -> CdpDecision {
    CdpDecision {
        allowed: false,
        reason,
        read_only,
    }
}

/// Decision for one raw CDP method, before any navigation parameter is read.
pub fn decide_cdp_method(method: &str) -> CdpDecision {
    let mut parts = method.split('.');
    let _domain = parts.next().unwrap_or_default();
    let verb = parts.next().unwrap_or_default();
    let read_only = matches!(
        verb,
        verb if verb.starts_with("get")
            || verb.starts_with("query")
            || verb == "queryAll"
            || verb.starts_with("resolve")
            || verb.starts_with("collect")
            || verb.starts_with("capture")
            || verb.starts_with("describe")
            || verb.starts_with("snapshot")
            || verb.starts_with("is")
    );
    if method.is_empty() || verb.is_empty() {
        return deny("malformed-method", read_only);
    }
    if !catalogued_methods().contains(method) {
        return deny("method-outside-exact-catalog", read_only);
    }
    allow(read_only)
}

/// Decision for a raw CDP command. `url` is required when method is
/// `Page.navigate`; for every other method it is ignored.
pub fn decide_cdp_command(method: &str, url: Option<&str>) -> CdpDecision {
    let method_decision = decide_cdp_method(method);
    if !method_decision.allowed {
        return method_decision;
    }
    if method != "Page.navigate" {
        return method_decision;
    }
    let Some(url) = url.filter(|url| !url.is_empty()) else {
        return deny("missing-navigation-url", method_decision.read_only);
    };
    if !is_navigable_url(url) {
        return deny(
            "navigation-url-outside-browser-policy",
            method_decision.read_only,
        );
    }
    method_decision
}
