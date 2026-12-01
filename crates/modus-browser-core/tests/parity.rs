use modus_browser_core::{locale, recents, security};
use serde_json::Value;

fn fixture() -> Value {
    serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/tests/fixtures/browser-pure-cases.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap()
}

#[test]
fn browser_pure_helpers_match_ts() {
    let f = fixture();
    for c in f["locale"].as_array().unwrap() {
        assert_eq!(
            locale::normalize_locale_tag(c["input"].as_str().unwrap()),
            c["output"]
        );
    }
    for c in f["acceptLanguage"].as_array().unwrap() {
        assert_eq!(
            locale::build_accept_language_header(c["input"].as_str().unwrap()),
            c["output"]
        );
    }
    for c in f["googleSearch"].as_array().unwrap() {
        assert_eq!(
            locale::google_search_url(c["query"].as_str().unwrap(), c["locale"].as_str().unwrap()),
            c["output"]
        );
    }
    for c in f["workspacePartition"].as_array().unwrap() {
        assert_eq!(
            security::workspace_partition(c["input"].as_str().unwrap()),
            c["output"]
        );
    }
    for c in f["navigable"].as_array().unwrap() {
        assert_eq!(
            security::is_navigable_url(c["input"].as_str().unwrap()),
            c["output"]
        );
    }
    for c in f["normalizeUrl"].as_array().unwrap() {
        assert_eq!(
            security::normalize_browser_url_for_locale(
                c["input"].as_str().unwrap(),
                c["locale"].as_str().unwrap()
            ),
            c["output"]
        );
    }
    for c in f["recentKey"].as_array().unwrap() {
        let actual = recents::browser_recent_key(c["input"].as_str().unwrap());
        assert_eq!(actual.map_or(Value::Null, Into::into), c["output"], "{c:?}");
    }
    for c in f["recentWrite"].as_array().unwrap() {
        let actual = recents::browser_recent_write(&c["input"]);
        assert_eq!(
            actual.map_or(Value::Null, Value::Object),
            c["output"],
            "{c:?}"
        );
    }
    assert_eq!(
        recents::MAX_RECENTS_PER_WORKSPACE,
        f["retentionLimit"].as_u64().unwrap() as usize
    );
}
