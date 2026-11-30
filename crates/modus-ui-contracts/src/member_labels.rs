//! Pure branch-value and member-label deduplication contracts.

pub fn branch_name_from_value(value: &str) -> Option<String> {
    if value.ends_with(":none") {
        return None;
    }
    for prefix in ["local:", "remote:", "worktree:"] {
        if let Some(name) = value.strip_prefix(prefix) {
            return (!name.is_empty()).then(|| name.to_string());
        }
    }
    (!value.is_empty()).then(|| value.to_string())
}

fn utf16_prefix(text: &str, length: usize) -> String {
    let mut units = 0usize;
    let mut end = text.len();
    for (byte_index, ch) in text.char_indices() {
        if units >= length {
            end = byte_index;
            break;
        }
        units += ch.len_utf16();
        if units > length {
            end = byte_index + ch.len_utf8();
            break;
        }
    }
    if units < length {
        end = text.len();
    }
    text[..end].to_string()
}

fn short_member_id(session_id: &str, length: usize) -> String {
    let compact = session_id
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .collect::<String>()
        .to_lowercase();
    let source = if compact.is_empty() {
        session_id.to_string()
    } else {
        compact
    };
    utf16_prefix(&source, length)
}

pub fn member_label_text(label: &serde_json::Value) -> String {
    let title = label
        .get("title")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if let Some(suffix) = label.get("suffix").and_then(serde_json::Value::as_str) {
        format!("{title} · {suffix}")
    } else {
        title.to_string()
    }
}

pub fn member_labels(members: &[serde_json::Value]) -> serde_json::Value {
    let mut by_title: std::collections::BTreeMap<String, Vec<(String, String)>> =
        std::collections::BTreeMap::new();
    for member in members {
        let session_id = member
            .get("sessionId")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string();
        let raw_title = member
            .get("title")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        let title = if raw_title.is_empty() {
            session_id.clone()
        } else {
            raw_title.to_string()
        };
        by_title
            .entry(title.to_lowercase())
            .or_default()
            .push((session_id, title));
    }
    let mut labels = serde_json::Map::new();
    for same in by_title.values() {
        if same.len() == 1 {
            let (session_id, title) = &same[0];
            labels.insert(session_id.clone(), serde_json::json!({ "title": title }));
            continue;
        }
        let longest = same
            .iter()
            .map(|(session_id, _)| session_id.encode_utf16().count())
            .max()
            .unwrap_or(0);
        let mut length = 4usize;
        while length < longest {
            let mut prefixes = std::collections::BTreeSet::new();
            for (session_id, _) in same {
                prefixes.insert(short_member_id(session_id, length));
            }
            if prefixes.len() == same.len() {
                break;
            }
            length += 1;
        }
        for (session_id, title) in same {
            labels.insert(
                session_id.clone(),
                serde_json::json!({
                    "title": title,
                    "suffix": short_member_id(session_id, length),
                }),
            );
        }
    }
    serde_json::Value::Object(labels)
}
