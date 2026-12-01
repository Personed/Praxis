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
        if crate::js_trim(name).is_empty() || name.chars().count() > 256 || out.contains(&name) {
            return None;
        }
        out.push(name);
    }
    Some(out.into_iter().map(str::to_owned).collect())
}

pub fn is_user_owned_global_config(source: &str, user_config_path: &str) -> bool {
    resolve_path(source) == resolve_path(user_config_path)
}
