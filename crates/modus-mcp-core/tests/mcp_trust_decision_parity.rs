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

struct FormatjsCollator(formatjs_intl_collator::Collator);

impl modus_mcp_core::trust::Utf16Collator for FormatjsCollator {
    fn compare_utf16_units(&self, left: &[u16], right: &[u16]) -> std::cmp::Ordering {
        match self.0.compare(left, right) {
            -1 => std::cmp::Ordering::Less,
            1 => std::cmp::Ordering::Greater,
            _ => std::cmp::Ordering::Equal,
        }
    }
}

fn canonical_host<'a>(
    collator: &'a FormatjsCollator,
    drive_cwds: &'a serde_json::Map<String, serde_json::Value>,
) -> modus_mcp_core::trust::CanonicalHost<'a> {
    modus_mcp_core::trust::CanonicalHost {
        platform: modus_mcp_core::config::NodePathPlatform::Posix,
        cwd: "/",
        drive_cwds,
        collator,
    }
}

fn test_collator() -> FormatjsCollator {
    FormatjsCollator(
        formatjs_intl_collator::Collator::new(
            &["en-US".to_string()],
            &formatjs_intl_collator::Options::default(),
        )
        .unwrap(),
    )
}

#[test]
fn mcp_trust_decision_matches_ts_fixtures() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/mcp-trust-decision-cases.json")).unwrap();
    let config = &fixture["config"];
    let workspace_root = fixture["workspaceRoot"].as_str().unwrap();
    let user_config_path = fixture["userConfigPath"].as_str().unwrap();
    let collator = test_collator();
    let empty_drive_cwds = serde_json::Map::new();
    let host = canonical_host(&collator, &empty_drive_cwds);
    let fingerprint = trust::get_mcp_config_fingerprint(config, workspace_root, &host);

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
            trust::decide_mcp_trust(
                config,
                workspace_root,
                user_config_path,
                stored.as_ref(),
                &host
            ),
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
            trust::decide_mcp_trust(&config, workspace_root, user_config_path, None, &host),
            case["expectedDecision"],
            "{} user decision",
            case["name"]
        );
    }
}
