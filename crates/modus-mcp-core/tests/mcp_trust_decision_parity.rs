use modus_mcp_core::trust;
use serde_json::Value;

fn replace_fingerprint(value: &Value, fingerprint: &str) -> Value {
    serde_json::from_str(
        &serde_json::to_string(value)
            .unwrap()
            .replace("$FINGERPRINT", fingerprint),
    )
    .unwrap()
}

#[test]
fn mcp_trust_decision_matches_ts_fixtures() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/mcp-trust-decision-cases.json")).unwrap();
    let config = &fixture["config"];
    let workspace_root = fixture["workspaceRoot"].as_str().unwrap();
    let user_config_path = fixture["userConfigPath"].as_str().unwrap();
    let fingerprint = trust::get_mcp_config_fingerprint(config, workspace_root);

    for case in fixture["projectCases"].as_array().unwrap() {
        let stored_text = case
            .get("storedText")
            .and_then(Value::as_str)
            .map(|text| text.replace("$FINGERPRINT", &fingerprint));
        let stored = trust::parse_stored_trust(stored_text.as_deref());
        let expected_stored = replace_fingerprint(&case["expectedStored"], &fingerprint);
        assert_eq!(
            stored
                .as_ref()
                .map(trust::stored_trust_to_json)
                .unwrap_or(Value::Null),
            expected_stored,
            "{} stored parse",
            case["name"]
        );
        assert_eq!(
            trust::decide_mcp_trust(config, workspace_root, user_config_path, stored.as_ref()),
            replace_fingerprint(&case["expectedDecision"], &fingerprint),
            "{} decision",
            case["name"]
        );
    }

    for case in fixture["userCases"].as_array().unwrap() {
        let mut config = fixture["userConfig"].clone();
        if let Some(allowlist) = case.get("readOnlyToolAllowlist") {
            config["readOnlyToolAllowlist"] = allowlist.clone();
        }
        assert_eq!(
            trust::decide_mcp_trust(&config, workspace_root, user_config_path, None),
            case["expectedDecision"],
            "{} user decision",
            case["name"]
        );
    }
}
