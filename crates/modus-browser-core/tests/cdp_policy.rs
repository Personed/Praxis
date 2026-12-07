use modus_browser_core::cdp_policy::{
    CdpCallerContext, CdpCallerSurface, CdpCommandInput, CdpProtocolContext, CdpTargetContext,
    cdp_catalog_audited_chromium, decide_cdp_command, decide_cdp_input, decide_cdp_method,
};
use serde_json::{Value, json};

fn complete_input<'a>(
    method: &'a str,
    params: Option<&'a Value>,
    chromium_version: &'a str,
) -> CdpCommandInput<'a> {
    CdpCommandInput {
        method,
        params,
        target: CdpTargetContext {
            tab_id: Some("tab"),
            target_id: Some("target"),
            root_session_id: Some("root-session"),
            ..CdpTargetContext::default()
        },
        caller: CdpCallerContext::default(),
        protocol: CdpProtocolContext { chromium_version },
    }
}

#[test]
fn cdp_policy_matches_committed_vectors() {
    let fixture: Value = serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/tests/fixtures/cdp-policy.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap();
    let chromium_version = cdp_catalog_audited_chromium().unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let method = case["method"].as_str().unwrap();
        let decision = decide_cdp_command(method, case["url"].as_str());
        assert_eq!(
            decision.allowed,
            case["allowed"].as_bool().unwrap(),
            "{case}"
        );
        assert_eq!(
            decision.read_only,
            case["readOnly"].as_bool().unwrap(),
            "{case}"
        );
        assert_eq!(decision.reason, case["reason"].as_str().unwrap(), "{case}");
        assert_eq!(
            decide_cdp_method(method).read_only,
            decision.read_only,
            "{case}"
        );

        let params = case["url"].as_str().map(|url| json!({ "url": url }));
        let input_decision =
            decide_cdp_input(complete_input(method, params.as_ref(), chromium_version));
        assert_eq!(input_decision, decision, "{case}");
    }

    let catalog: Value = serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/../../apps/desktop/src/main/browser/cdp/cdp-method-catalog.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap();
    for method in catalog["methods"].as_array().unwrap() {
        let method = method.as_str().unwrap();
        assert!(
            fixture["cases"].as_array().unwrap().iter().any(|case| {
                case["method"].as_str() == Some(method) && case["allowed"].as_bool() == Some(true)
            }),
            "differential coverage missing for {method}"
        );
    }
}

#[test]
fn cdp_url_canonicalization_matches_shared_fixture() {
    let fixture: Value = serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/tests/fixtures/cdp-url-canonicalization.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let raw = case["raw"].as_str().unwrap();
        let canonical = case["canonical"].as_str().unwrap();
        assert_ne!(raw, canonical, "{name}");
        assert_eq!(url::Url::parse(raw).unwrap().as_str(), canonical, "{name}");
    }
}

#[test]
fn cdp_complete_input_accepts_navigation_params() {
    let chromium_version = cdp_catalog_audited_chromium().unwrap();
    let params = json!({ "url": "https://example.com/" });
    let decision = decide_cdp_input(complete_input(
        "Page.navigate",
        Some(&params),
        chromium_version,
    ));
    assert!(decision.allowed, "{decision:?}");
}

#[test]
fn cdp_complete_input_fails_closed_on_malformed_params() {
    let chromium_version = cdp_catalog_audited_chromium().unwrap();
    let params = json!(["https://example.com/"]);
    let decision = decide_cdp_input(complete_input(
        "Page.navigate",
        Some(&params),
        chromium_version,
    ));
    assert!(!decision.allowed);
    assert_eq!(decision.reason, "malformed-params");
}

#[test]
fn cdp_complete_input_fails_closed_on_protocol_mismatch() {
    let decision = decide_cdp_input(complete_input("Runtime.evaluate", None, "0.0.0.0"));
    assert!(!decision.allowed);
    assert_eq!(decision.reason, "protocol-version-mismatch");
}

#[test]
fn cdp_complete_input_fails_closed_on_internal_caller_until_typed_channel() {
    let chromium_version = cdp_catalog_audited_chromium().unwrap();
    let mut input = complete_input("Runtime.evaluate", None, chromium_version);
    input.caller.surface = CdpCallerSurface::InternalPrivileged;
    let decision = decide_cdp_input(input);
    assert!(!decision.allowed);
    assert_eq!(decision.reason, "internal-caller-channel-unimplemented");
}

#[test]
fn cdp_complete_input_fails_closed_on_missing_target_context() {
    let chromium_version = cdp_catalog_audited_chromium().unwrap();
    let mut input = complete_input("Runtime.evaluate", None, chromium_version);
    input.target = CdpTargetContext::default();
    let decision = decide_cdp_input(input);
    assert!(!decision.allowed);
    assert_eq!(decision.reason, "missing-target-context");
}
