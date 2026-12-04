use modus_agent_runtime::subagent_admission::decide_subagent_admission;
use serde_json::Value;

#[test]
fn subagent_admission_matches_committed_vectors() {
    let fixture: Value = serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/tests/fixtures/subagent-admission.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let decision = decide_subagent_admission(
            case["explicit"].as_str(),
            case["available"].as_bool().unwrap(),
        );
        assert_eq!(
            decision.allowed,
            case["allowed"].as_bool().unwrap(),
            "{case}"
        );
        assert_eq!(
            decision.explicit,
            case["explicitDecision"].as_bool().unwrap(),
            "{case}"
        );
    }
}
