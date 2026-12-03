use modus_mcp_core::{config, service, trust};
use serde_json::{Map, Value};

fn fixture() -> Value {
    serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/tests/fixtures/mcp-pure-cases.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap()
}

fn env(case: &Value) -> Map<String, Value> {
    case.get("env")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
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
    case: &'a Value,
    drive_cwds: &'a serde_json::Map<String, serde_json::Value>,
) -> modus_mcp_core::trust::CanonicalHost<'a> {
    let host = &case["host"];
    modus_mcp_core::trust::CanonicalHost {
        platform: if host["platform"].as_str() == Some("win32") {
            modus_mcp_core::config::NodePathPlatform::Win32
        } else {
            modus_mcp_core::config::NodePathPlatform::Posix
        },
        cwd: host["cwd"].as_str().unwrap(),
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
fn mcp_pure_helpers_match_ts() {
    let f = fixture();
    for c in f["interpolate"].as_array().unwrap() {
        assert_eq!(
            config::interpolate_env(c["input"].as_str().unwrap(), &env(c)),
            c["output"]
        );
    }
    for c in f["serverMapDetection"].as_array().unwrap() {
        let actual = config::find_server_map(&c["input"]);
        assert_eq!(
            actual.map_or(Value::Null, |m| Value::Object(m.clone())),
            c["output"],
            "{c:?}"
        );
    }
    for c in f["parseCases"].as_array().unwrap() {
        let text = serde_json::to_string(&c["input"]).unwrap();
        assert_eq!(
            serde_json::to_string(&config::parse_mcp_config(
                &text,
                c["source"].as_str().unwrap(),
                &env(c)
            ))
            .unwrap(),
            serde_json::to_string(&c["output"]).unwrap(),
            "{}",
            c["name"]
        );
    }
    for c in f["pathJoin"].as_array().unwrap() {
        let platform = match c["platform"].as_str().unwrap() {
            "win32" => config::NodePathPlatform::Win32,
            _ => config::NodePathPlatform::Posix,
        };
        let parts: Vec<_> = c["parts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|part| part.as_str().unwrap())
            .collect();
        assert_eq!(config::node_join(platform, &parts), c["output"]);
    }
    for c in f["pathResolve"].as_array().unwrap() {
        let platform = match c["platform"].as_str().unwrap() {
            "win32" => config::NodePathPlatform::Win32,
            _ => config::NodePathPlatform::Posix,
        };
        let parts: Vec<_> = c["parts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|part| part.as_str().unwrap())
            .collect();
        let empty = Map::new();
        let drive_cwds = c["driveCwds"].as_object().unwrap_or(&empty);
        assert_eq!(
            config::node_resolve(platform, c["cwd"].as_str().unwrap(), drive_cwds, &parts),
            c["output"],
            "{}",
            c["name"]
        );
    }
    for c in f["paths"].as_array().unwrap() {
        let home = c["home"].as_str().unwrap();
        let cwd = c["cwd"].as_str().unwrap();
        assert_eq!(
            config::user_mcp_config_path_for(config::NodePathPlatform::Posix, home),
            c["user"]
        );
        assert_eq!(
            config::mcp_config_paths_for(config::NodePathPlatform::Posix, cwd, home),
            c["paths"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        );
        assert_eq!(
            config::default_mcp_config_path_for(config::NodePathPlatform::Posix, cwd),
            c["default"]
        );
    }
    for c in f["loadFiles"].as_array().unwrap() {
        assert_eq!(
            serde_json::to_string(&config::load_mcp_config_files(
                c["files"].as_array().unwrap(),
                &env(c)
            ))
            .unwrap(),
            serde_json::to_string(&c["output"]).unwrap()
        );
    }
    let collator = test_collator();
    let empty_drive_cwds = Map::new();
    for c in f["trust"].as_array().unwrap() {
        let fixture_drive_cwds = c["host"]["driveCwds"]
            .as_object()
            .unwrap_or(&empty_drive_cwds);
        let host = canonical_host(&collator, c, fixture_drive_cwds);
        let root = c["workspaceRoot"].as_str().unwrap();
        assert_eq!(
            trust::canonical_config(&c["config"], root, &host),
            c["canonical"],
            "{} shape",
            c["name"]
        );
        assert_eq!(
            trust::canonical_config_json(&c["config"], root, &host),
            c["canonicalJson"],
            "{} bytes",
            c["name"]
        );
        assert_eq!(
            trust::get_mcp_config_fingerprint(&c["config"], root, &host),
            c["fingerprint"]
        );
        assert_eq!(trust::trust_key(&c["config"], root, &host), c["trustKey"]);
    }
    for c in f["validateStoredAllowlist"].as_array().unwrap() {
        let actual = trust::validate_allowlist(Some(&c["input"]));
        assert_eq!(actual.map_or(Value::Null, |v| v.into()), c["output"]);
    }
    for c in f["userOwned"].as_array().unwrap() {
        let host = modus_mcp_core::trust::CanonicalHost {
            platform: modus_mcp_core::config::NodePathPlatform::Posix,
            cwd: "/",
            drive_cwds: &empty_drive_cwds,
            collator: &collator,
        };
        assert_eq!(
            trust::is_user_owned_global_config(
                c["source"].as_str().unwrap(),
                c["userPath"].as_str().unwrap(),
                &host,
            ),
            c["output"]
        );
    }
    for c in f["toolNames"].as_array().unwrap() {
        assert_eq!(
            service::mcp_tool_name(
                c["server"].as_str().unwrap(),
                c["tool"].as_str().unwrap(),
                c["mode"].as_str().unwrap(),
                c.get("configIdentity").and_then(Value::as_str),
            ),
            c["output"]
        );
    }
    for c in f["truncate"].as_array().unwrap() {
        assert_eq!(
            service::truncate_utf8(
                c["input"].as_str().unwrap(),
                c["maxBytes"].as_u64().unwrap() as usize
            ),
            c["output"]
        );
    }
    for c in f["parametersSchema"].as_array().unwrap() {
        assert_eq!(
            serde_json::to_string(&service::to_parameters_schema(c.get("input"))).unwrap(),
            serde_json::to_string(&c["output"]).unwrap()
        );
    }
    for c in f["staticProjection"].as_array().unwrap() {
        assert_eq!(
            serde_json::to_string(&service::mcp_tool_static_projection(&c["input"])).unwrap(),
            serde_json::to_string(&c["output"]).unwrap()
        );
    }
    for c in f["agentContent"].as_array().unwrap() {
        assert_eq!(
            serde_json::to_string(&service::to_agent_content(
                c["items"].as_array().unwrap(),
                c.get("appended").and_then(Value::as_str),
            ))
            .unwrap(),
            serde_json::to_string(&c["output"]).unwrap()
        );
    }
}
