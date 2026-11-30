//! Pure settings navigation filtering and grouping contracts.

use crate::mentions::fold_without_diacritics;

pub fn filter_settings_nav(items: &[serde_json::Value], query: &str) -> Vec<serde_json::Value> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return items.to_vec();
    }
    let needle_folded = fold_without_diacritics(&needle);
    items
        .iter()
        .filter(|item| {
            let label_lower = item
                .get("label")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_lowercase();
            label_lower.contains(&needle)
                || fold_without_diacritics(&label_lower).contains(&needle_folded)
        })
        .cloned()
        .collect()
}

pub fn group_settings_nav(
    items: &[serde_json::Value],
    groups: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    groups
        .iter()
        .map(|group| {
            let id = group
                .get("id")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let grouped = items
                .iter()
                .filter(|item| item.get("group").and_then(serde_json::Value::as_str) == Some(id))
                .cloned()
                .collect::<Vec<_>>();
            serde_json::json!({ "group": group, "items": grouped })
        })
        .collect()
}
