use crate::posix_resolve;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

pub fn sorted_record(record: &Map<String, Value>) -> Map<String, Value> {
    let mut entries: Vec<_> = record.iter().collect();
    entries.sort_by_key(|(key, _)| *key);
    entries
        .into_iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

fn resolve_path(path: &str) -> String {
    posix_resolve("/", path)
}

pub fn canonical_config(config: &Value, workspace_root: &str) -> Value {
    let mut common = Map::new();
    common.insert("version".into(), 1.into());
    common.insert("workspaceRoot".into(), resolve_path(workspace_root).into());
    common.insert(
        "source".into(),
        resolve_path(config.get("source").and_then(Value::as_str).unwrap_or("")).into(),
    );
    common.insert(
        "name".into(),
        config.get("name").cloned().unwrap_or(Value::Null),
    );
    common.insert(
        "enabled".into(),
        config.get("enabled").cloned().unwrap_or(Value::Null),
    );
    common.insert(
        "transport".into(),
        config.get("transport").cloned().unwrap_or(Value::Null),
    );
    let mut requested: Vec<_> = config
        .get("readOnlyToolAllowlist")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    requested.sort_by(|a, b| a.as_str().unwrap_or("").cmp(b.as_str().unwrap_or("")));
    common.insert("requestedReadOnlyToolAllowlist".into(), requested.into());
    if config.get("transport").and_then(Value::as_str) == Some("stdio") {
        common.insert(
            "command".into(),
            config.get("command").cloned().unwrap_or(Value::Null),
        );
        common.insert(
            "args".into(),
            config.get("args").cloned().unwrap_or(Value::Null),
        );
        common.insert(
            "env".into(),
            sorted_record(
                &config
                    .get("env")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default(),
            )
            .into(),
        );
        if let Some(cwd) = config.get("cwd").and_then(Value::as_str) {
            common.insert("cwd".into(), resolve_path(cwd).into());
        }
    } else {
        common.insert(
            "url".into(),
            config.get("url").cloned().unwrap_or(Value::Null),
        );
        common.insert(
            "headers".into(),
            sorted_record(
                &config
                    .get("headers")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default(),
            )
            .into(),
        );
    }
    Value::Object(common)
}

fn sha256_hex(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

pub fn get_mcp_config_fingerprint(config: &Value, workspace_root: &str) -> String {
    sha256_hex(&serde_json::to_string(&canonical_config(config, workspace_root)).unwrap())
}

pub fn trust_key(config: &Value, workspace_root: &str) -> String {
    let identity = [
        resolve_path(workspace_root),
        resolve_path(config.get("source").and_then(Value::as_str).unwrap_or("")),
        config
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .into(),
    ]
    .join("\0");
    format!("mcp.trust:v1:{}", sha256_hex(&identity))
}

pub fn validate_allowlist(value: Option<&Value>) -> Option<Vec<String>> {
    let items = value?.as_array()?;
    if items.len() > 100 {
        return None;
    }
    let mut out = Vec::new();
    for item in items {
        let name = item.as_str()?;
        if crate::js_trim(name).is_empty()
            || name.encode_utf16().count() > 256
            || out.contains(&name)
        {
            return None;
        }
        out.push(name);
    }
    Some(out.into_iter().map(str::to_owned).collect())
}

pub fn is_user_owned_global_config(source: &str, user_config_path: &str) -> bool {
    resolve_path(source) == resolve_path(user_config_path)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredMcpTrust {
    pub fingerprint: String,
    pub read_only_tool_allowlist: Vec<String>,
}

fn is_lowercase_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// Pure validation of the serialized trust row shape used by `readStoredTrust`.
/// Database access remains outside this shadow helper.
pub fn parse_stored_trust(value: Option<&str>) -> Option<StoredMcpTrust> {
    let parsed: Value = serde_json::from_str(value?).ok()?;
    let record = parsed.as_object()?;
    if parsed.is_array() {
        return None;
    }
    let version = record.get("version")?.as_f64()?;
    if version != 1.0 {
        return None;
    }
    let fingerprint = record.get("fingerprint")?.as_str()?;
    if !is_lowercase_sha256_hex(fingerprint) {
        return None;
    }
    let read_only_tool_allowlist = validate_allowlist(record.get("readOnlyToolAllowlist"))?;
    Some(StoredMcpTrust {
        fingerprint: fingerprint.to_string(),
        read_only_tool_allowlist,
    })
}

pub fn stored_trust_to_json(stored: &StoredMcpTrust) -> Value {
    let mut output = Map::new();
    output.insert("version".to_string(), 1.into());
    output.insert("fingerprint".to_string(), stored.fingerprint.clone().into());
    output.insert(
        "readOnlyToolAllowlist".to_string(),
        stored
            .read_only_tool_allowlist
            .iter()
            .cloned()
            .collect::<Vec<_>>()
            .into(),
    );
    Value::Object(output)
}

/// Pure `readMcpTrust` decision with database state and host paths supplied
/// explicitly. It never reads or mutates trust storage.
pub fn decide_mcp_trust(
    config: &Value,
    workspace_root: &str,
    user_config_path: &str,
    stored: Option<&StoredMcpTrust>,
) -> Value {
    let source = config.get("source").and_then(Value::as_str).unwrap_or("");
    let mut output = Map::new();
    if is_user_owned_global_config(source, user_config_path) {
        output.insert("trusted".to_string(), true.into());
        output.insert(
            "readOnlyToolAllowlist".to_string(),
            validate_allowlist(config.get("readOnlyToolAllowlist"))
                .unwrap_or_default()
                .into_iter()
                .collect::<Vec<_>>()
                .into(),
        );
        return Value::Object(output);
    }

    let fingerprint = get_mcp_config_fingerprint(config, workspace_root);
    let trusted = stored.is_some_and(|stored| stored.fingerprint == fingerprint);
    output.insert("trusted".to_string(), trusted.into());
    output.insert(
        "readOnlyToolAllowlist".to_string(),
        if trusted {
            stored
                .map(|stored| stored.read_only_tool_allowlist.clone())
                .unwrap_or_default()
        } else {
            Vec::new()
        }
        .into_iter()
        .collect::<Vec<_>>()
        .into(),
    );
    Value::Object(output)
}
