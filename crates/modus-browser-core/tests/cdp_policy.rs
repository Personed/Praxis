use modus_browser_core::cdp_policy::{decide_cdp_command, decide_cdp_method};
use serde_json::Value;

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
        assert_eq!(
            decide_cdp_method(method).read_only,
            decision.read_only,
            "{case}"
        );
    }
}
