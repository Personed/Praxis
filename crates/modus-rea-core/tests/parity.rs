use modus_rea_core::*;
use serde_json::Value;
fn fixture() -> Value {
    serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/tests/fixtures/rea-pure-cases.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap()
}
fn compact(v: &Value) -> String {
    serde_json::to_string(v).unwrap()
}
#[test]
fn rea_pure_helpers_match_ts() {
    let f = fixture();
    for c in f["ownerKeys"].as_array().unwrap() {
        assert_eq!(
            owner_key(
                c["sessionId"].as_str().unwrap(),
                c["generation"].as_str().unwrap()
            ),
            c["output"]
        )
    }
    for c in f["safeEnvironment"].as_array().unwrap() {
        assert_eq!(
            compact(&Value::Object(safe_environment(
                c["env"].as_object().unwrap(),
                c["cache"].as_str().unwrap()
            ))),
            compact(&c["output"])
        )
    }
    for c in f["normalizeTools"].as_array().unwrap() {
        assert_eq!(
            compact(&normalize_tools(c["input"].as_array().unwrap()).into()),
            compact(&c["output"])
        )
    }
    for c in f["jsonByteLength"].as_array().unwrap() {
        assert_eq!(
            json_byte_length(&c["input"]),
            c["output"].as_u64().unwrap() as usize
        )
    }
    for c in f["catalogPages"].as_array().unwrap() {
        assert_eq!(
            compact(&rea_catalog_page(
                c["tools"].as_array().unwrap(),
                &c["query"]
            )),
            compact(&c["output"])
        )
    }
    for c in f["workerAdmission"].as_array().unwrap() {
        assert_eq!(
            compact(&rea_worker_admission(
                c["active"].as_bool().unwrap(),
                c["retired"].as_bool().unwrap(),
                c["count"].as_u64().unwrap() as usize
            )),
            compact(&c["output"])
        )
    }
    for c in f["callAdmission"].as_array().unwrap() {
        assert_eq!(
            compact(&rea_call_admission(
                c["active"].as_bool().unwrap(),
                c["queued"].as_u64().unwrap() as usize
            )),
            compact(&c["output"])
        )
    }
    for c in f["nodeVersions"].as_array().unwrap() {
        assert_eq!(
            is_supported_node_version(c["input"].as_str().unwrap()),
            c["output"]
        )
    }
    for c in f["versionTokens"].as_array().unwrap() {
        assert_eq!(version_token(c["input"].as_str().unwrap()), c["output"])
    }
    for c in f["settings"].as_array().unwrap() {
        assert_eq!(
            compact(&parse_rea_settings_content(c["content"].as_str().unwrap())),
            compact(&c["output"]),
            "{}",
            c["content"]
        )
    }
    for c in f["serializeSettings"].as_array().unwrap() {
        assert_eq!(
            serialize_rea_settings(c["enabled"].as_bool().unwrap()),
            c["output"]
        )
    }
    for c in f["supervisor"].as_array().unwrap() {
        assert_eq!(
            rea_supervisor_candidates(&c["input"]),
            c["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        );
        let existing = c["existing"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        match resolve_rea_supervisor_path(&c["input"], &existing) {
            Ok(path) => assert_eq!(path, c["output"]),
            Err(error) => assert_eq!(error, c["error"]),
        }
    }
    for c in f["boundedSmall"].as_array().unwrap() {
        assert_eq!(compact(&bounded_result(&c["input"])), compact(&c["output"]))
    }
    let large = &f["boundedLarge"];
    let text = large["repeat"]
        .as_str()
        .unwrap()
        .repeat(large["count"].as_u64().unwrap() as usize);
    let input = serde_json::json!({"content":[{"type":"text","text":text}]});
    let out = bounded_result(&input);
    assert!(json_byte_length(&out) <= large["maxBytes"].as_u64().unwrap() as usize);
    assert!(
        out["content"][0]["text"]
            .as_str()
            .unwrap()
            .ends_with(large["marker"].as_str().unwrap())
    );
    assert_eq!(out["content"][0]["type"], "text");
}
