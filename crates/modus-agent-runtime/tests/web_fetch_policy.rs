use modus_agent_runtime::web_fetch_policy::{
    WebFetchRedirectDecision, WebFetchResolutionDecision, decide_web_fetch_read,
    decide_web_fetch_redirect, decide_web_fetch_resolution, decide_web_fetch_url,
};
use serde_json::Value;

fn fixture() -> Value {
    serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/tests/fixtures/web-fetch-policy.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap()
}

#[test]
fn web_fetch_policy_matches_committed_vectors() {
    let fixture = fixture();
    for case in fixture["urls"].as_array().unwrap() {
        let decision = decide_web_fetch_url(case["input"].as_str().unwrap(), case["base"].as_str());
        assert_eq!(
            decision.allowed,
            case["allowed"].as_bool().unwrap(),
            "{case}"
        );
    }
    for case in fixture["addresses"].as_array().unwrap() {
        let addresses = case["addresses"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        let actual = decide_web_fetch_resolution(&addresses);
        let action = match &actual {
            WebFetchResolutionDecision::UseAll => "useAll",
            WebFetchResolutionDecision::Blocked { .. } => "blocked",
            WebFetchResolutionDecision::Empty => "empty",
            WebFetchResolutionDecision::Invalid => "invalid",
        };
        assert_eq!(action, case["action"].as_str().unwrap(), "{case}");
        if let WebFetchResolutionDecision::Blocked { address } = actual {
            assert_eq!(address, case["blocked"].as_str().unwrap(), "{case}");
        }
    }
    for case in fixture["redirects"].as_array().unwrap() {
        let actual = decide_web_fetch_redirect(
            case["status"].as_u64().unwrap() as u16,
            case["location"].as_str(),
            case["current"].as_str().unwrap(),
            case["count"].as_u64().unwrap() as u32,
        );
        let (action, url) = match actual {
            WebFetchRedirectDecision::NotRedirect => ("notRedirect", None),
            WebFetchRedirectDecision::Follow { url } => ("follow", Some(url)),
            WebFetchRedirectDecision::Deny { .. } => ("deny", None),
        };
        assert_eq!(action, case["action"].as_str().unwrap(), "{case}");
        assert_eq!(url.as_deref(), case["url"].as_str(), "{case}");
    }
    for case in fixture["reads"].as_array().unwrap() {
        let actual = decide_web_fetch_read(
            case["consumed"].as_u64().unwrap() as usize,
            case["chunk"].as_u64().unwrap() as usize,
            case["limit"].as_u64().unwrap() as usize,
        );
        assert_eq!(actual.action, case["action"].as_str().unwrap(), "{case}");
        assert_eq!(
            actual.accepted_bytes,
            case["accepted"].as_u64().unwrap() as usize,
            "{case}"
        );
        assert_eq!(
            actual.truncated,
            case["truncated"].as_bool().unwrap(),
            "{case}"
        );
    }
}
