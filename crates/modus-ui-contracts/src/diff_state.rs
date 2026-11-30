use serde_json::{Map, Value};

/// Return the expansion set after toggling one key, preserving insertion order.
pub fn toggle_expanded_key(set: &[String], key: &str) -> Vec<String> {
    if set.iter().any(|entry| entry == key) {
        set.iter()
            .filter(|entry| entry.as_str() != key)
            .cloned()
            .collect()
    } else {
        set.iter()
            .cloned()
            .chain(std::iter::once(key.to_string()))
            .collect()
    }
}

/// Drop expanded rows that no longer exist in the current diff snapshot.
pub fn prune_expanded_keys(set: &[String], valid_keys: &[String]) -> Vec<String> {
    set.iter()
        .filter(|entry| valid_keys.iter().any(|valid| valid == *entry))
        .cloned()
        .collect()
}

/// Drop keyed cache records that no longer exist in the current snapshot.
pub fn prune_record_keys(record: &Value, valid_keys: &[String]) -> Value {
    let mut next = Map::new();
    for (key, value) in record.as_object().into_iter().flatten() {
        if valid_keys.iter().any(|valid| valid == key) {
            next.insert(key.clone(), value.clone());
        }
    }
    Value::Object(next)
}

/// Split a workspace-relative path into its directory prefix and file name.
pub fn split_diff_path(path: &str) -> (String, String) {
    let normalized = path.replace('\\', "/");
    match normalized.rfind('/') {
        Some(slash) => (
            normalized[..=slash].to_string(),
            normalized[slash + 1..].to_string(),
        ),
        None => (String::new(), normalized),
    }
}
