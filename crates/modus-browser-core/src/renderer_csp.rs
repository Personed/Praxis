//! Stable production-intent decision API for the renderer CSP half of SEC-06.
//!
//! Pure validation of the static policy string. Tauri config remains the live
//! enforcement source; this API is the reference decision the Rust shell will
//! consume when configuration loading is ported.

use serde::Serialize;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RendererCspDecision {
    pub allowed: bool,
    pub reasons: Vec<&'static str>,
}

fn directives(csp: &str) -> Vec<(&str, Vec<&str>)> {
    csp.split(';')
        .filter_map(|directive| {
            let mut parts = directive.split_whitespace();
            let name = parts.next()?;
            Some((name, parts.collect()))
        })
        .collect()
}

fn directive<'a>(directives: &'a [(&str, Vec<&'a str>)], name: &str) -> Option<&'a Vec<&'a str>> {
    directives
        .iter()
        .find(|(directive, _)| *directive == name)
        .map(|(_, values)| values)
}

/// Validate the renderer CSP invariants that prevent script, object, form,
/// embedding, base-url, and network escape paths. This is a decision API, not
/// a general CSP parser.
pub fn decide_renderer_csp(csp: &str) -> RendererCspDecision {
    let directives = directives(csp);
    let mut reasons = Vec::new();
    let Some(default_src) = directive(&directives, "default-src") else {
        reasons.push("missing-default-src");
        return RendererCspDecision {
            allowed: false,
            reasons,
        };
    };
    if !default_src.contains(&"'self'") {
        reasons.push("default-src-not-self");
    }
    let Some(script_src) = directive(&directives, "script-src") else {
        reasons.push("missing-script-src");
        return RendererCspDecision {
            allowed: false,
            reasons,
        };
    };
    if !script_src.contains(&"'self'") {
        reasons.push("script-src-not-self");
    }
    if script_src.as_slice() != ["'self'"] {
        reasons.push("script-src-not-self-only");
    }
    if directive(&directives, "frame-src") != Some(&vec!["'self'"]) {
        reasons.push("frame-src-not-self-only");
    }
    if script_src.contains(&"'unsafe-inline'") {
        reasons.push("script-src-unsafe-inline");
    }
    if script_src
        .iter()
        .any(|value| value.starts_with("http:") || value.starts_with("https:"))
    {
        reasons.push("script-src-remote-origin");
    }
    for (name, reason) in [
        ("object-src", "object-src-not-none"),
        ("base-uri", "base-uri-not-none"),
        ("form-action", "form-action-not-none"),
        ("frame-ancestors", "frame-ancestors-not-none"),
    ] {
        if directive(&directives, name) != Some(&vec!["'none'"]) {
            reasons.push(reason);
        }
    }
    let Some(connect_src) = directive(&directives, "connect-src") else {
        reasons.push("missing-connect-src");
        return RendererCspDecision {
            allowed: false,
            reasons,
        };
    };
    if connect_src.iter().any(|value| value.starts_with("https:")) {
        reasons.push("connect-src-remote-https");
    }
    for required in [
        "'self'",
        "ipc:",
        "http://ipc.localhost",
        "http://127.0.0.1:*",
        "ws://127.0.0.1:*",
    ] {
        if !connect_src.contains(&required) {
            reasons.push("connect-src-missing-app-or-loopback-origin");
            break;
        }
    }
    if connect_src
        .iter()
        .any(|value| *value == "http://localhost:*" || *value == "ws://localhost:*")
    {
        reasons.push("connect-src-localhost-wildcard");
    }
    if connect_src.iter().any(|value| {
        value.starts_with("http:")
            && !["http://ipc.localhost", "http://127.0.0.1:*"].contains(value)
    }) {
        reasons.push("connect-src-remote-http");
    }
    RendererCspDecision {
        allowed: reasons.is_empty(),
        reasons,
    }
}
