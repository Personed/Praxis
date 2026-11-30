//! Pure mention parsing, suggestion, and markdown linking contracts.

use crate::member_labels::{member_label_text, member_labels};
use crate::utf16_len;
use crate::workspace_links::encode_uri_component;

fn byte_index_for_utf16(text: &str, utf16_index: usize) -> Option<usize> {
    if utf16_index == 0 {
        return Some(0);
    }
    let mut units = 0usize;
    for (byte_index, ch) in text.char_indices() {
        if units == utf16_index {
            return Some(byte_index);
        }
        units += ch.len_utf16();
        if units == utf16_index {
            return Some(byte_index + ch.len_utf8());
        }
        if units > utf16_index {
            return None;
        }
    }
    (units == utf16_index).then_some(text.len())
}

pub fn active_mention_query(text: &str, caret_index: usize) -> serde_json::Value {
    let Some(byte_end) = byte_index_for_utf16(text, caret_index) else {
        return serde_json::Value::Null;
    };
    let before = &text[..byte_end];
    let mut token_start = before.len();
    for (byte_index, ch) in before.char_indices().rev() {
        if !ch.is_whitespace() && ch != '@' {
            token_start = byte_index;
            continue;
        }
        if ch != '@' {
            return serde_json::Value::Null;
        }
        let starts_token = byte_index == 0
            || before[..byte_index]
                .chars()
                .next_back()
                .is_some_and(char::is_whitespace);
        if !starts_token {
            return serde_json::Value::Null;
        }
        let query = &before[token_start..];
        return serde_json::json!({
            "start": utf16_len(&before[..byte_index]),
            "query": query,
        });
    }
    serde_json::Value::Null
}

fn mention_suggestion(
    member: &serde_json::Value,
    duplicate_title: bool,
    suffix: Option<&str>,
    rank: isize,
) -> serde_json::Value {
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
    let insert = if duplicate_title {
        session_id.clone()
    } else {
        title.clone()
    };
    let mut result = serde_json::json!({
        "sessionId": session_id,
        "title": title,
        "insert": insert,
        "duplicateTitle": duplicate_title,
        "rank": rank,
    });
    if duplicate_title {
        if let Some(suffix) = suffix {
            result["suffix"] = serde_json::Value::String(suffix.to_string());
        }
    }
    result
}

pub fn mention_suggestions(query: &str, members: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let labels = member_labels(members);
    let mut counts: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
    for member in members {
        let key = member
            .get("title")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim()
            .to_lowercase();
        *counts.entry(key).or_default() += 1;
    }
    let needle = query.to_lowercase();
    let mut rows: Vec<(usize, serde_json::Value, isize, bool)> = members
        .iter()
        .enumerate()
        .map(|(index, member)| {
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
            let count_key = raw_title.to_lowercase();
            let duplicate_title = counts.get(&count_key).copied().unwrap_or(0) > 1;
            let title_key = title.to_lowercase();
            let rank = title_key
                .find(&needle)
                .map(|pos| utf16_len(&title_key[..pos]) as isize)
                .unwrap_or(-1);
            let session_prefix = session_id.to_lowercase().starts_with(&needle);
            let suffix = labels
                .get(&session_id)
                .and_then(|label| label.get("suffix"))
                .and_then(serde_json::Value::as_str);
            (
                index,
                mention_suggestion(member, duplicate_title, suffix, rank),
                rank,
                session_prefix,
            )
        })
        .filter(|(_, _, rank, session_prefix)| *rank >= 0 || *session_prefix)
        .collect();
    rows.sort_by_key(|(index, _, rank, _)| (if *rank < 0 { 1 } else { *rank }, *index));
    rows.into_iter()
        .map(|(_, mut item, _, _)| {
            if let serde_json::Value::Object(map) = &mut item {
                map.remove("rank");
            }
            item
        })
        .collect()
}

#[derive(Clone)]
struct MentionHandle {
    handle: String,
    session_ids: Vec<String>,
    label: String,
}

fn mention_handles(members: &[serde_json::Value]) -> Vec<MentionHandle> {
    let labels = member_labels(members);
    let mut title_handles: Vec<(String, MentionHandle)> = Vec::new();
    for member in members {
        let session_id = member
            .get("sessionId")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string();
        let title = member
            .get("title")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() {
            continue;
        }
        let key = title.to_lowercase();
        if let Some((_, handle)) = title_handles
            .iter_mut()
            .find(|(existing, _)| *existing == key)
        {
            handle.session_ids.push(session_id);
        } else {
            title_handles.push((
                key,
                MentionHandle {
                    handle: title.clone(),
                    session_ids: vec![session_id],
                    label: title,
                },
            ));
        }
    }
    let mut handles: Vec<MentionHandle> = title_handles
        .into_iter()
        .map(|(_, handle)| handle)
        .collect();
    for member in members {
        let session_id = member
            .get("sessionId")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string();
        let fallback = member
            .get("title")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        let label = labels
            .get(&session_id)
            .map(member_label_text)
            .unwrap_or_else(|| {
                if fallback.is_empty() {
                    session_id.clone()
                } else {
                    fallback.to_string()
                }
            });
        handles.push(MentionHandle {
            handle: session_id.clone(),
            session_ids: vec![session_id],
            label,
        });
    }
    handles.sort_by(|a, b| utf16_len(&b.handle).cmp(&utf16_len(&a.handle)));
    handles
}

fn chars_equal_insensitive(left: char, right: char) -> bool {
    left.to_lowercase().eq(right.to_lowercase())
}

fn mention_match_end(text: &str, at: usize, handle: &str) -> Option<usize> {
    if text.as_bytes().get(at) != Some(&b'@') {
        return None;
    }
    let mut cursor = at + 1;
    for expected in handle.chars() {
        let actual = text.get(cursor..)?.chars().next()?;
        if !chars_equal_insensitive(actual, expected) {
            return None;
        }
        cursor += actual.len_utf8();
    }
    if text[cursor..]
        .chars()
        .next()
        .is_some_and(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '-'))
    {
        return None;
    }
    Some(cursor)
}

fn split_mentions_in_text(text: &str, members: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let mut taken: Vec<(usize, usize, MentionHandle)> = Vec::new();
    for handle in mention_handles(members) {
        if handle.handle.trim().is_empty() {
            continue;
        }
        for (at, ch) in text.char_indices() {
            if ch != '@' {
                continue;
            }
            let Some(end) = mention_match_end(text, at, &handle.handle) else {
                continue;
            };
            if taken
                .iter()
                .any(|(start, taken_end, _)| at < *taken_end && end > *start)
            {
                continue;
            }
            taken.push((at, end, handle.clone()));
        }
    }
    taken.sort_by_key(|(start, _, _)| *start);
    let mut segments = Vec::new();
    let mut cursor = 0usize;
    for (start, end, handle) in taken {
        if start > cursor {
            segments.push(serde_json::json!({ "kind": "text", "text": &text[cursor..start] }));
        }
        segments.push(serde_json::json!({
            "kind": "mention",
            "text": &text[start..end],
            "sessionIds": handle.session_ids,
            "label": handle.label,
        }));
        cursor = end;
    }
    if cursor < text.len() {
        segments.push(serde_json::json!({ "kind": "text", "text": &text[cursor..] }));
    }
    segments
}

pub fn split_mentions(text: &str, members: &[serde_json::Value]) -> Vec<serde_json::Value> {
    split_mentions_in_text(text, members)
}

pub fn mention_href(session_ids: &[String]) -> String {
    let encoded = session_ids
        .iter()
        .map(|id| encode_uri_component(id))
        .collect::<Vec<_>>()
        .join(",");
    format!("https://modus.workspace/mention?id={encoded}")
}

pub fn is_mention_href(href: Option<&str>) -> bool {
    href.is_some_and(|value| value.starts_with("https://modus.workspace/mention?"))
}

fn escape_markdown_label(text: &str) -> String {
    let mut escaped = String::new();
    for ch in text.chars() {
        if matches!(ch, '[' | ']' | '\\') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}
fn find_code_end(markdown: &str, start: usize) -> Option<usize> {
    let rest = markdown.get(start..)?;
    if rest.starts_with("```") {
        let search_from = start + 3;
        if let Some(relative) = markdown.get(search_from..)?.find("```") {
            Some(search_from + relative + 3)
        } else {
            Some(markdown.len())
        }
    } else if rest.starts_with('`') {
        let mut cursor = start + 1;
        for (relative, ch) in markdown.get(start + 1..)?.char_indices() {
            if ch == '`' {
                return Some(start + 1 + relative + 1);
            }
            if ch == '\n' {
                return None;
            }
            cursor = start + 1 + relative;
        }
        let _ = cursor;
        None
    } else {
        None
    }
}

fn markdown_code_parts(markdown: &str) -> Vec<(String, bool)> {
    let mut parts = Vec::new();
    let mut plain_start = 0usize;
    let mut cursor = 0usize;
    while cursor < markdown.len() {
        let Some(ch) = markdown[cursor..].chars().next() else {
            break;
        };
        if ch != '`' {
            cursor += ch.len_utf8();
            continue;
        }
        if let Some(end) = find_code_end(markdown, cursor) {
            if plain_start < cursor {
                parts.push((markdown[plain_start..cursor].to_string(), false));
            }
            parts.push((markdown[cursor..end].to_string(), true));
            cursor = end;
            plain_start = end;
        } else {
            cursor += ch.len_utf8();
        }
    }
    if plain_start < markdown.len() {
        parts.push((markdown[plain_start..].to_string(), false));
    }
    parts
}

pub fn link_mentions_in_markdown(markdown: &str, members: &[serde_json::Value]) -> String {
    markdown_code_parts(markdown)
        .into_iter()
        .map(|(part, is_code)| {
            if is_code {
                part
            } else {
                split_mentions_in_text(&part, members)
                    .into_iter()
                    .map(|segment| {
                        if segment.get("kind").and_then(serde_json::Value::as_str)
                            == Some("mention")
                        {
                            let label = segment
                                .get("label")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("");
                            let ids = segment
                                .get("sessionIds")
                                .and_then(serde_json::Value::as_array)
                                .map(|ids| {
                                    ids.iter()
                                        .filter_map(serde_json::Value::as_str)
                                        .map(str::to_string)
                                        .collect::<Vec<_>>()
                                })
                                .unwrap_or_default();
                            format!(
                                "[@{}]({})",
                                escape_markdown_label(label),
                                mention_href(&ids)
                            )
                        } else {
                            segment
                                .get("text")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("")
                                .to_string()
                        }
                    })
                    .collect::<String>()
            }
        })
        .collect()
}

pub(crate) fn fold_without_diacritics(text: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    text.nfd()
        .filter(|ch| !unicode_normalization::char::is_combining_mark(*ch))
        .collect()
}
