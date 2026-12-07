use modus_permission_core::*;
use serde_json::Value;

fn fixture() -> Value {
    serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/tests/fixtures/permission-pure-cases.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap()
}

#[test]
fn permission_pure_helpers_match_ts() {
    let f = fixture();
    for c in f["normalizeTarget"].as_array().unwrap() {
        assert_eq!(
            normalize_permission_target(c["input"].as_str().unwrap()),
            c["output"]
        );
    }
    for c in f["normalizeCwd"].as_array().unwrap() {
        assert_eq!(
            normalize_approval_cwd_from(c["cwd"].as_str().unwrap(), c["base"].as_str().unwrap()),
            c["output"]
        );
    }
    for c in f["projectModeKey"].as_array().unwrap() {
        assert_eq!(
            project_approval_mode_key_from(c["cwd"].as_str().unwrap(), c["base"].as_str().unwrap()),
            c["output"]
        );
    }
    for c in f["scopeValidation"].as_array().unwrap() {
        let actual =
            validate_permission_decision_scope(c["decision"].as_str().unwrap(), c.get("scope"));
        match c.get("error").and_then(Value::as_str) {
            Some(error) => assert_eq!(actual.unwrap_err(), error),
            None => assert!(actual.is_ok()),
        }
    }
    for c in f["effectiveDecision"].as_array().unwrap() {
        assert_eq!(
            effective_permission_decision(
                c["decision"].as_str().unwrap(),
                c.get("scope"),
                c.get("action").and_then(Value::as_str),
            ),
            c["output"]
        );
    }
    for c in f["denialSuffix"].as_array().unwrap() {
        assert_eq!(
            denial_target_suffix(c["input"].as_str().unwrap()),
            c["output"]
        );
    }
    for c in f["decisionEnvelope"].as_array().unwrap() {
        assert_eq!(
            serde_json::to_string(&permission_decision_envelope(&c["input"])).unwrap(),
            serde_json::to_string(&c["output"]).unwrap()
        );
    }
    for c in f["approvalMode"].as_array().unwrap() {
        let project = c.get("project").and_then(Value::as_str);
        assert_eq!(
            resolve_approval_mode(c["global"].as_str().unwrap(), project),
            c["resolved"]
        );
        assert_eq!(
            serde_json::to_string(&approval_mode_state_from(
                c["global"].as_str().unwrap(),
                project
            ))
            .unwrap(),
            serde_json::to_string(&c["state"]).unwrap()
        );
    }
    for c in f["workspaceLookup"].as_array().unwrap() {
        assert_eq!(
            workspace_allow_lookup_input(&c["input"]).unwrap_or(Value::Null),
            c["output"]
        );
    }
}
