//! Stable production-intent decision API for SEC-03 raw CDP admission.
//!
//! Pure input-to-decision functions; the TypeScript CDP bridge remains the live
//! enforcement path until the Rust browser plugin is wired. Unknown domains and
//! methods fail closed. `CdpCommandInput` carries the complete decision input
//! required by the SEC-03 contract; cross-target/session enforcement is still
//! the later transport-boundary slice and is not opened here.

use serde::Serialize;

const CATALOG_JSON: &str =
    include_str!("../../../apps/desktop/src/main/browser/cdp/cdp-method-catalog.json");

struct EmbeddedCatalog {
    audited_chromium: String,
    methods: std::collections::HashSet<String>,
}

fn embedded_catalog() -> Option<&'static EmbeddedCatalog> {
    static CATALOG: std::sync::OnceLock<Option<EmbeddedCatalog>> = std::sync::OnceLock::new();
    CATALOG
        .get_or_init(|| {
            let value = serde_json::from_str::<serde_json::Value>(CATALOG_JSON).ok()?;
            let audited_chromium = value.get("auditedChromium")?.as_str()?.to_owned();
            let methods = value
                .get("methods")?
                .as_array()?
                .iter()
                .filter_map(serde_json::Value::as_str)
                .map(str::to_owned)
                .collect();
            Some(EmbeddedCatalog {
                audited_chromium,
                methods,
            })
        })
        .as_ref()
}

/// Chromium version against which the embedded exact-method catalog was audited.
pub fn cdp_catalog_audited_chromium() -> Option<&'static str> {
    embedded_catalog().map(|catalog| catalog.audited_chromium.as_str())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpDecision {
    pub allowed: bool,
    pub reason: &'static str,
    pub read_only: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum CdpCallerSurface {
    #[default]
    Agent,
    InternalPrivileged,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CdpCallerContext<'a> {
    pub surface: CdpCallerSurface,
    pub tool_name: Option<&'a str>,
    pub agent_session_id: Option<&'a str>,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CdpTargetContext<'a> {
    pub tab_id: Option<&'a str>,
    pub target_id: Option<&'a str>,
    pub session_id: Option<&'a str>,
    pub root_session_id: Option<&'a str>,
    pub frame_id: Option<&'a str>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CdpProtocolContext<'a> {
    pub chromium_version: &'a str,
}

/// Complete input for one raw CDP admission decision.
///
/// Target and caller fields are part of the production-intent input contract.
/// They are deliberately not used to widen admission here: internal privileged
/// callers fail closed until the typed internal channel lands, and foreign or
/// child target scoping remains the transport-enforcement slice.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CdpCommandInput<'a> {
    pub method: &'a str,
    pub params: Option<&'a serde_json::Value>,
    pub target: CdpTargetContext<'a>,
    pub caller: CdpCallerContext<'a>,
    pub protocol: CdpProtocolContext<'a>,
}

fn is_cdp_navigation_url_allowed(raw_url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw_url) else {
        return false;
    };
    match parsed.scheme() {
        "http" | "https" => true,
        "about" => parsed.as_str() == "about:blank",
        _ => false,
    }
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

fn cdp_method_read_only(method: &str) -> bool {
    let verb = method.split('.').nth(1).unwrap_or_default();
    verb.starts_with("get")
        || verb.starts_with("query")
        || verb == "queryAll"
        || verb.starts_with("resolve")
        || verb.starts_with("collect")
        || verb.starts_with("capture")
        || verb.starts_with("describe")
        || verb.starts_with("snapshot")
        || verb.starts_with("is")
}

/// Decision for one raw CDP method, before any navigation parameter is read.
pub fn decide_cdp_method(method: &str) -> CdpDecision {
    let read_only = cdp_method_read_only(method);
    let verb = method.split('.').nth(1).unwrap_or_default();
    if method.is_empty() || verb.is_empty() {
        return deny("malformed-method", read_only);
    }
    let Some(catalog) = embedded_catalog() else {
        return deny("embedded-catalog-invalid", read_only);
    };
    if !catalog.methods.contains(method) {
        return deny("method-outside-exact-catalog", read_only);
    }
    allow(read_only)
}

/// Pure decision for the complete production-intent CDP command input.
pub fn decide_cdp_input(input: CdpCommandInput<'_>) -> CdpDecision {
    let read_only = cdp_method_read_only(input.method);
    if input.caller.surface == CdpCallerSurface::InternalPrivileged {
        return deny("internal-caller-channel-unimplemented", read_only);
    }
    let target_missing = input.target.tab_id.is_none_or(str::is_empty)
        || input.target.target_id.is_none_or(str::is_empty)
        || input.target.root_session_id.is_none_or(str::is_empty);
    if target_missing {
        return deny("missing-target-context", read_only);
    }
    if input.params.is_some_and(|params| !params.is_object()) {
        return deny("malformed-params", read_only);
    }
    let Some(catalog) = embedded_catalog() else {
        return deny("embedded-catalog-invalid", read_only);
    };
    if input.protocol.chromium_version != catalog.audited_chromium {
        return deny("protocol-version-mismatch", read_only);
    }

    let method_decision = decide_cdp_method(input.method);
    if !method_decision.allowed {
        return method_decision;
    }
    if input.method != "Page.navigate" {
        return method_decision;
    }
    let Some(url) = input
        .params
        .and_then(|params| params.get("url"))
        .and_then(serde_json::Value::as_str)
        .filter(|url| !url.is_empty())
    else {
        return deny("missing-navigation-url", method_decision.read_only);
    };
    if !is_cdp_navigation_url_allowed(url) {
        return deny(
            "navigation-url-outside-browser-policy",
            method_decision.read_only,
        );
    }
    method_decision
}

/// Backwards-compatible reference wrapper for the original method+url API.
///
/// New production wiring should call `decide_cdp_input` directly with complete
/// target, caller and protocol context. This compatibility wrapper supplies a
/// syntactically complete non-production reference context so existing parity
/// vectors keep exercising the same decision path; production wiring must use
/// transport-resolved target identity and the real browser protocol version.
pub fn decide_cdp_command(method: &str, url: Option<&str>) -> CdpDecision {
    let params = url.map(|url| serde_json::json!({ "url": url }));
    decide_cdp_input(CdpCommandInput {
        method,
        params: params.as_ref(),
        target: CdpTargetContext {
            tab_id: Some("reference-tab"),
            target_id: Some("reference-target"),
            root_session_id: Some("reference-root-session"),
            ..CdpTargetContext::default()
        },
        caller: CdpCallerContext::default(),
        protocol: CdpProtocolContext {
            chromium_version: cdp_catalog_audited_chromium().unwrap_or(""),
        },
    })
}
