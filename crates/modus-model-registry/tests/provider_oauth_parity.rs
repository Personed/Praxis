use modus_model_registry::provider_oauth::*;
use serde_json::Value;

fn fixture() -> Value {
    serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/tests/fixtures/provider-oauth-cases.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap()
}
fn same(actual: Value, expected: &Value, label: &str) {
    assert_eq!(
        serde_json::to_string(&actual).unwrap(),
        serde_json::to_string(expected).unwrap(),
        "{label}"
    );
}
fn obj(v: &Value) -> &serde_json::Map<String, Value> {
    v.as_object().unwrap()
}
fn hex_bytes(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}
#[test]
fn provider_oauth_matches_ts() {
    let f = fixture();
    for c in f["base64url"].as_array().unwrap() {
        assert_eq!(
            base64url(&hex_bytes(c["hex"].as_str().unwrap())),
            c["output"]
        );
    }
    for c in f["oauthErrors"].as_array().unwrap() {
        same(
            oauth_error(c["payload"].as_object(), c["status"].as_u64().unwrap()),
            &c["output"],
            "oauth error",
        );
    }
    for c in f["tokenResponses"].as_array().unwrap() {
        match parse_token_response(
            obj(&c["payload"]),
            c["now"].as_f64().unwrap(),
            c["fallback"].as_str(),
            c["current"].as_str(),
        ) {
            Ok(v) => same(Value::Object(v), &c["output"], "token response"),
            Err(e) => assert_eq!(e, c["error"]),
        }
    }
    for c in f["projectIds"].as_array().unwrap() {
        assert_eq!(project_id(obj(&c["input"])), c["output"]);
    }
    for c in f["piCredentials"].as_array().unwrap() {
        same(
            Value::Object(pi_credentials(obj(&c["tokens"]), c["project"].as_str())),
            &c["output"],
            "pi credentials",
        );
    }
    for c in f["credentialMatches"].as_array().unwrap() {
        assert_eq!(
            credentials_match(
                c.get("current").and_then(Value::as_object),
                obj(&c["supplied"]),
                c["currentProject"].as_str(),
                c["suppliedProject"].as_str(),
            ),
            c["output"].as_bool().unwrap()
        );
    }
    for c in f["suppliedTokenSets"].as_array().unwrap() {
        same(
            Value::Object(supplied_token_set(obj(&c["input"]))),
            &c["output"],
            "supplied token set",
        );
    }
    for c in f["refreshDecisions"].as_array().unwrap() {
        assert_eq!(
            oauth_refresh_decision(
                c["type"].as_str(),
                c["expires"].as_f64().unwrap(),
                c["now"].as_f64().unwrap(),
            ),
            c["output"].as_str().unwrap()
        );
    }
    for c in f["removeRejected"].as_array().unwrap() {
        same(
            remove_rejected_credential_data(c["content"].as_str(), obj(&c["rejected"])),
            &c["output"],
            "remove rejected",
        );
    }
    for c in f["sensitiveEnvKeys"].as_array().unwrap() {
        assert_eq!(
            is_sensitive_env_key(c["input"].as_str().unwrap()),
            c["output"].as_bool().unwrap()
        );
    }
    for c in f["filterEnv"].as_array().unwrap() {
        let allowed = c["allowed"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect::<Vec<_>>();
        same(
            Value::Object(filter_env(obj(&c["input"]), &allowed)),
            &c["output"],
            "filter env",
        );
    }
    for c in f["maskSecrets"].as_array().unwrap() {
        assert_eq!(mask_secret(c["input"].as_str().unwrap()), c["output"]);
    }
}
