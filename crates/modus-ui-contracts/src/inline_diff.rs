//! Pure inline edit/write diff projection contracts.

use crate::session_view_contracts::normalize_to_lf;

fn diff_text_lines(content: &str) -> Vec<String> {
    let normalized = normalize_to_lf(content);
    if normalized.is_empty() {
        return Vec::new();
    }
    let mut lines = normalized
        .split('\n')
        .map(str::to_string)
        .collect::<Vec<_>>();
    if lines.last().is_some_and(|line| line.is_empty()) {
        lines.pop();
    }
    lines
}

fn diff_json_line(
    kind: &str,
    old_line: Option<usize>,
    new_line: Option<usize>,
    text: &str,
) -> serde_json::Value {
    let mut line = serde_json::Map::new();
    line.insert(
        "kind".to_string(),
        serde_json::Value::String(kind.to_string()),
    );
    if let Some(new_line) = new_line {
        line.insert("newLine".to_string(), serde_json::json!(new_line));
    }
    if let Some(old_line) = old_line {
        line.insert("oldLine".to_string(), serde_json::json!(old_line));
    }
    line.insert(
        "text".to_string(),
        serde_json::Value::String(text.to_string()),
    );
    serde_json::Value::Object(line)
}

fn diff_cap_lines(
    lines: Vec<serde_json::Value>,
    max_lines: usize,
) -> (Vec<serde_json::Value>, bool, usize) {
    if lines.len() <= max_lines {
        return (lines, false, 0);
    }
    let hidden = lines.len() - max_lines;
    (lines.into_iter().take(max_lines).collect(), true, hidden)
}

fn diff_options(options: Option<&serde_json::Value>) -> (usize, usize) {
    let context = options
        .and_then(|value| value.get("context"))
        .and_then(serde_json::Value::as_u64)
        .map(|value| value as usize)
        .unwrap_or(3);
    let max_lines = options
        .and_then(|value| value.get("maxLines"))
        .and_then(serde_json::Value::as_u64)
        .map(|value| value as usize)
        .unwrap_or(600);
    (context, max_lines)
}

fn append_patch_hunks(
    lines: &mut Vec<serde_json::Value>,
    counts: &mut (usize, usize),
    old_text: &str,
    new_text: &str,
    context: usize,
) {
    let old_normalized = normalize_to_lf(old_text);
    let new_normalized = normalize_to_lf(new_text);
    let diff = similar::TextDiff::from_lines(old_normalized.as_str(), new_normalized.as_str());
    for (hunk_index, group) in diff.grouped_ops(context).iter().enumerate() {
        if hunk_index > 0 {
            lines.push(diff_json_line("gap", None, None, "⋯"));
        }
        for op in group {
            for change in diff.iter_changes(op) {
                let value = change.value();
                let text = value.strip_suffix('\n').unwrap_or(value);
                match change.tag() {
                    similar::ChangeTag::Equal => lines.push(diff_json_line(
                        "context",
                        change.old_index().map(|index| index + 1),
                        change.new_index().map(|index| index + 1),
                        text,
                    )),
                    similar::ChangeTag::Insert => {
                        lines.push(diff_json_line(
                            "add",
                            None,
                            change.new_index().map(|index| index + 1),
                            text,
                        ));
                        counts.0 += 1;
                    }
                    similar::ChangeTag::Delete => {
                        lines.push(diff_json_line(
                            "del",
                            change.old_index().map(|index| index + 1),
                            None,
                            text,
                        ));
                        counts.1 += 1;
                    }
                }
            }
        }
    }
}

fn inline_diff_result(
    lines: Vec<serde_json::Value>,
    added: usize,
    removed: usize,
    max_lines: usize,
) -> serde_json::Value {
    let (lines, truncated, hidden_line_count) = diff_cap_lines(lines, max_lines);
    serde_json::json!({
        "lines": lines,
        "added": added,
        "removed": removed,
        "truncated": truncated,
        "hiddenLineCount": hidden_line_count,
    })
}

pub fn compute_edit_inline_diff(
    edits: &[serde_json::Value],
    options: Option<&serde_json::Value>,
) -> serde_json::Value {
    let (context, max_lines) = diff_options(options);
    let mut lines = Vec::new();
    let mut counts = (0usize, 0usize);
    for (edit_index, edit) in edits.iter().enumerate() {
        let Some(old_text) = edit.get("oldText").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let Some(new_text) = edit.get("newText").and_then(serde_json::Value::as_str) else {
            continue;
        };
        if edit_index > 0 && !lines.is_empty() {
            lines.push(diff_json_line("gap", None, None, "⋯"));
        }
        append_patch_hunks(&mut lines, &mut counts, old_text, new_text, context);
    }
    inline_diff_result(lines, counts.0, counts.1, max_lines)
}

pub fn compute_write_inline_diff(
    content: &str,
    options: Option<&serde_json::Value>,
) -> serde_json::Value {
    let (_, max_lines) = diff_options(options);
    let source_lines = diff_text_lines(content);
    let lines = source_lines
        .iter()
        .enumerate()
        .map(|(index, text)| diff_json_line("add", None, Some(index + 1), text))
        .collect::<Vec<_>>();
    inline_diff_result(lines, source_lines.len(), 0, max_lines)
}

fn read_diff_edits(args: &serde_json::Value) -> Vec<serde_json::Value> {
    args.get("edits")
        .and_then(serde_json::Value::as_array)
        .map(|edits| {
            edits
                .iter()
                .filter(|edit| {
                    edit.get("oldText")
                        .and_then(serde_json::Value::as_str)
                        .is_some()
                        && edit
                            .get("newText")
                            .and_then(serde_json::Value::as_str)
                            .is_some()
                })
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

pub fn inline_diff_from_tool_args(
    name: &str,
    args: Option<&serde_json::Value>,
    options: Option<&serde_json::Value>,
) -> Option<serde_json::Value> {
    let args = args?;
    if !args.is_object() {
        return None;
    }
    match name {
        "edit" => {
            let edits = read_diff_edits(args);
            if edits.is_empty() {
                None
            } else {
                Some(compute_edit_inline_diff(&edits, options))
            }
        }
        "write" => args
            .get("content")
            .and_then(serde_json::Value::as_str)
            .map(|content| compute_write_inline_diff(content, options)),
        _ => None,
    }
}

pub(crate) fn nonempty_json_array<'a>(
    value: Option<&'a serde_json::Value>,
) -> Option<&'a serde_json::Value> {
    value.filter(|value| value.as_array().is_some_and(|items| !items.is_empty()))
}
