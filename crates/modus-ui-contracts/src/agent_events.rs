//! Agent-event folding, deduplication, and cursor-page merge contracts.
//!
//! These functions mirror the renderer's structural event-history behavior.
//! They intentionally operate on `serde_json::Value` because the event schema is
//! shared with TypeScript through versioned fixtures rather than a Rust-only
//! type hierarchy.

fn agent_event_type(event: &serde_json::Value) -> Option<&str> {
    event.get("type").and_then(serde_json::Value::as_str)
}

fn agent_fold_key(event: &serde_json::Value) -> Option<String> {
    if let Some(run_id) = event.get("runId").and_then(serde_json::Value::as_str) {
        return Some(format!("{}:{run_id}", agent_event_type(event)?));
    }
    let event_type = agent_event_type(event)?;
    match event_type {
        "message.started" | "message.completed" | "message.delta" | "thinking.delta" => event
            .get("messageId")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("{event_type}:{id}")),
        "tool.output" | "tool.delta" => event
            .get("toolCallId")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("{event_type}:{id}")),
        "session.status" => event
            .get("sessionId")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("{event_type}:{id}")),
        _ => None,
    }
}

fn agent_event_cursor(item: &serde_json::Value) -> Option<i64> {
    item.get("event")
        .and_then(|event| event.get("eventCursor"))
        .and_then(serde_json::Value::as_i64)
}

fn agent_cursor_range(item: &serde_json::Value) -> Option<(i64, i64)> {
    if let Some(range) = item.get("sourceCursorRange") {
        let first = range.get("first").and_then(serde_json::Value::as_i64)?;
        let last = range.get("last").and_then(serde_json::Value::as_i64)?;
        return Some((first, last));
    }
    agent_event_cursor(item).map(|cursor| (cursor, cursor))
}

pub(crate) fn json_object_merge(
    base: &serde_json::Value,
    overlay: &serde_json::Value,
) -> serde_json::Value {
    let mut out = base.as_object().cloned().unwrap_or_default();
    if let Some(overlay) = overlay.as_object() {
        for (key, value) in overlay {
            out.insert(key.clone(), value.clone());
        }
    }
    serde_json::Value::Object(out)
}

pub(crate) fn json_set(
    item: &serde_json::Value,
    key: &str,
    value: serde_json::Value,
) -> serde_json::Value {
    let mut out = item.as_object().cloned().unwrap_or_default();
    out.insert(key.to_string(), value);
    serde_json::Value::Object(out)
}

fn fold_agent_event_into(
    previous: &serde_json::Value,
    next: &serde_json::Value,
) -> serde_json::Value {
    if previous
        .get("optimistic")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
        && !next
            .get("optimistic")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
    {
        return next.clone();
    }
    if !previous
        .get("optimistic")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
        && next
            .get("optimistic")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
    {
        return previous.clone();
    }
    let prev = previous
        .get("event")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let cur = next
        .get("event")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let previous_range = agent_cursor_range(previous);
    let next_range = agent_cursor_range(next);
    let source_cursor_range = match (previous_range, next_range) {
        (Some((pf, pl)), Some((nf, nl))) => Some((pf.min(nf), pl.max(nl))),
        (Some(range), None) | (None, Some(range)) => Some(range),
        (None, None) => None,
    };
    let with_end = |item: &serde_json::Value| {
        let mut out = item.clone();
        if let Some((first, last)) = source_cursor_range {
            out = json_set(
                &out,
                "sourceCursorRange",
                serde_json::json!({"first": first, "last": last}),
            );
        }
        if let Some(created_at) = next.get("createdAt") {
            out = json_set(&out, "updatedAt", created_at.clone());
        }
        out
    };
    let prev_type = agent_event_type(&prev);
    let cur_type = agent_event_type(&cur);
    let accumulated = matches!(
        (prev_type, cur_type),
        (Some("message.delta"), Some("message.delta"))
            | (Some("thinking.delta"), Some("thinking.delta"))
            | (Some("tool.output"), Some("tool.output"))
    );
    if accumulated {
        if let (Some((pf, pl)), Some((nf, nl))) = (previous_range, next_range) {
            if nf <= pf && nl >= pl {
                return with_end(next);
            }
            if pf <= nf && pl >= nl {
                return with_end(previous);
            }
        }
    }
    if matches!(
        (prev_type, cur_type),
        (Some("message.delta"), Some("message.delta"))
            | (Some("thinking.delta"), Some("thinking.delta"))
    ) {
        let mut event = json_object_merge(&prev, &cur);
        let delta = format!(
            "{}{}",
            prev.get("delta")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(""),
            cur.get("delta")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
        );
        event = json_set(&event, "delta", serde_json::Value::String(delta));
        let merged = json_set(previous, "event", event);
        return with_end(&merged);
    }
    if prev_type == Some("tool.output") && cur_type == Some("tool.output") {
        let mut event = json_object_merge(&prev, &cur);
        let output = format!(
            "{}{}",
            prev.get("output")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(""),
            cur.get("output")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
        );
        event = json_set(&event, "output", serde_json::Value::String(output));
        let merged = json_set(previous, "event", event);
        return with_end(&merged);
    }
    next.clone()
}

pub fn append_agent_events(
    events: &[serde_json::Value],
    next_items: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let mut result = events.to_vec();
    let mut index_by_key = std::collections::HashMap::<String, usize>::new();
    for (index, entry) in result.iter().enumerate() {
        if let Some(event) = entry.get("event") {
            if let Some(key) = agent_fold_key(event) {
                index_by_key.insert(key, index);
            }
        }
    }
    for item in next_items {
        let key = item.get("event").and_then(agent_fold_key);
        if let Some(key) = key {
            if let Some(at) = index_by_key.get(&key).copied() {
                result[at] = fold_agent_event_into(&result[at], item);
                continue;
            }
            index_by_key.insert(key, result.len());
        }
        result.push(item.clone());
    }
    result
}

pub fn fold_agent_events(items: &[serde_json::Value]) -> Vec<serde_json::Value> {
    append_agent_events(&[], items)
}

fn cursor_in_ranges(cursor: i64, ranges: Option<&Vec<(i64, i64)>>) -> bool {
    ranges.is_some_and(|ranges| {
        ranges
            .iter()
            .any(|(first, last)| cursor >= *first && cursor <= *last)
    })
}

fn unique_items_against_existing(
    events: &[serde_json::Value],
    next_items: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let mut known_ids = events
        .iter()
        .filter_map(|item| {
            item.get("id")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        })
        .collect::<std::collections::HashSet<_>>();
    let mut ranges_by_key = std::collections::HashMap::<String, Vec<(i64, i64)>>::new();
    for item in events {
        let Some(event) = item.get("event") else {
            continue;
        };
        let Some(key) = agent_fold_key(event) else {
            continue;
        };
        let Some(range) = agent_cursor_range(item) else {
            continue;
        };
        ranges_by_key.entry(key).or_default().push(range);
    }
    next_items
        .iter()
        .filter(|item| {
            let id = item
                .get("id")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            if known_ids.contains(id) {
                return false;
            }
            known_ids.insert(id.to_string());
            let key = item.get("event").and_then(agent_fold_key);
            let cursor = agent_event_cursor(item);
            !(key.is_some()
                && cursor.is_some_and(|cursor| {
                    cursor_in_ranges(cursor, key.as_ref().and_then(|key| ranges_by_key.get(key)))
                }))
        })
        .cloned()
        .collect()
}

pub fn append_unique_agent_events(
    events: &[serde_json::Value],
    next_items: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let unique = unique_items_against_existing(events, next_items);
    append_agent_events(events, &unique)
}

pub fn prepend_agent_event_page(
    current: &[serde_json::Value],
    older: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let mut combined = unique_items_against_existing(current, older);
    combined.extend(current.iter().cloned());
    fold_agent_events(&combined)
}
