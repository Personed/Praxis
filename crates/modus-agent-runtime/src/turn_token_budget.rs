//! Pure per-turn token budget estimation and memory headroom decisions.

use serde_json::{Map, Value};

use crate::compaction_policy::{calculate_compaction_metrics, get_compaction_policy};
use crate::js::{is_js_whitespace, json_stringify, number_value, utf16_len};

const ESTIMATED_IMAGE_CHARS: usize = 4800;

/// Shared local chars/4 estimate, measured in JavaScript UTF-16 code units.
pub fn estimate_text_tokens(text: &str) -> usize {
    utf16_len(text).div_ceil(4)
}

fn ascii_case_insensitive_at(bytes: &[u8], position: usize, needle: &str) -> bool {
    bytes
        .get(position..position + needle.len())
        .is_some_and(|slice| slice.eq_ignore_ascii_case(needle.as_bytes()))
}

fn opening_tag_end(text: &str, start: usize, tag: &str, allow_attributes: bool) -> Option<usize> {
    let bytes = text.as_bytes();
    let tag_start = start + 1;
    if !ascii_case_insensitive_at(bytes, tag_start, tag) {
        return None;
    }
    let after_tag = tag_start + tag.len();
    if bytes.get(after_tag) == Some(&b'>') {
        return Some(after_tag + 1);
    }
    if !allow_attributes {
        return None;
    }
    let first = text.get(after_tag..)?.chars().next()?;
    if !is_js_whitespace(first) {
        return None;
    }
    let mut position = after_tag + first.len_utf8();
    while position < bytes.len() {
        if bytes[position] == b'>' {
            return Some(position + 1);
        }
        position += 1;
    }
    None
}

fn closing_tag_end(text: &str, from: usize, tag: &str) -> Option<(usize, usize)> {
    let bytes = text.as_bytes();
    let closing = format!("</{tag}>");
    let mut position = from;
    while position + closing.len() <= bytes.len() {
        if bytes[position] == b'<' && ascii_case_insensitive_at(bytes, position, &closing) {
            return Some((position, position + closing.len()));
        }
        position += 1;
    }
    None
}

fn scan_tag_blocks(text: &str, tags: &[&str], allow_attributes: bool) -> Vec<String> {
    let bytes = text.as_bytes();
    let mut blocks = Vec::new();
    let mut position = 0;
    while position < bytes.len() {
        if bytes[position] != b'<' {
            position += 1;
            continue;
        }
        let mut matched = false;
        for tag in tags {
            let Some(content_start) = opening_tag_end(text, position, tag, allow_attributes) else {
                continue;
            };
            if let Some((_close_start, close_end)) = closing_tag_end(text, content_start, tag) {
                blocks.push(text[position..close_end].to_owned());
                position = close_end;
                matched = true;
                break;
            }
        }
        if !matched {
            position += 1;
        }
    }
    blocks
}

/// Extracts global/workspace rule blocks from the assembled system prompt,
/// matching the production regex including case-insensitive closing tags.
pub fn rules_blocks_from_system_prompt(system_prompt: &str) -> Vec<String> {
    scan_tag_blocks(
        system_prompt,
        &["global_guidance", "project_rules", "project_instructions"],
        true,
    )
}

fn collect_strings(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::String(text) => out.push(text.clone()),
        Value::Array(items) => {
            for item in items {
                collect_strings(item, out);
            }
        }
        Value::Object(record) => {
            for key in ["text", "thinking", "command", "output"] {
                if let Some(Value::String(text)) = record.get(key) {
                    out.push(text.clone());
                }
            }
            if let Some(content) = record.get("content") {
                collect_strings(content, out);
            }
        }
        _ => {}
    }
}

/// Extracts project-memory envelopes from user-message text parts only.
pub fn project_memory_blocks_from_messages(messages: &[Value]) -> Vec<String> {
    let mut text_parts = Vec::new();
    for message in messages {
        if message.get("role").and_then(Value::as_str) == Some("user") {
            collect_strings(message, &mut text_parts);
        }
    }
    let mut blocks = Vec::new();
    for text in text_parts {
        blocks.extend(scan_tag_blocks(&text, &["project_memory_context"], false));
    }
    blocks
}

fn text_and_image_content_chars(content: Option<&Value>) -> usize {
    match content {
        Some(Value::String(text)) => utf16_len(text),
        Some(Value::Array(blocks)) => blocks
            .iter()
            .map(|block| {
                let object = block.as_object();
                match object
                    .and_then(|block| block.get("type"))
                    .and_then(Value::as_str)
                {
                    Some("text") => object
                        .and_then(|block| block.get("text"))
                        .and_then(Value::as_str)
                        .map_or(0, utf16_len),
                    Some("image") => ESTIMATED_IMAGE_CHARS,
                    _ => 0,
                }
            })
            .sum(),
        _ => 0,
    }
}

/// pi's chars/4 message estimator, including its fixed image estimate and the
/// role-specific fields visible in serialized production messages.
pub fn estimate_pi_message_tokens(message: &Value) -> usize {
    let chars = match message.get("role").and_then(Value::as_str) {
        Some("user") => text_and_image_content_chars(message.get("content")),
        Some("assistant") => message
            .get("content")
            .and_then(Value::as_array)
            .map_or(0, |blocks| {
                blocks
                    .iter()
                    .map(|block| {
                        let Some(object) = block.as_object() else {
                            return 0;
                        };
                        match object.get("type").and_then(Value::as_str) {
                            Some("text") => object
                                .get("text")
                                .and_then(Value::as_str)
                                .map_or(0, utf16_len),
                            Some("thinking") => object
                                .get("thinking")
                                .and_then(Value::as_str)
                                .map_or(0, utf16_len),
                            Some("toolCall") => {
                                object
                                    .get("name")
                                    .and_then(Value::as_str)
                                    .map_or(0, utf16_len)
                                    + object.get("arguments").map_or(0, |arguments| {
                                        utf16_len(&json_stringify(arguments, ""))
                                    })
                            }
                            _ => 0,
                        }
                    })
                    .sum()
            }),
        Some("custom" | "toolResult") => text_and_image_content_chars(message.get("content")),
        Some("bashExecution") => {
            message
                .get("command")
                .and_then(Value::as_str)
                .map_or(0, utf16_len)
                + message
                    .get("output")
                    .and_then(Value::as_str)
                    .map_or(0, utf16_len)
        }
        Some("branchSummary" | "compactionSummary") => message
            .get("summary")
            .and_then(Value::as_str)
            .map_or(0, utf16_len),
        _ => 0,
    };
    chars.div_ceil(4)
}

fn serialized_tool_tokens(tool: &Value) -> usize {
    let name = tool.get("name").and_then(Value::as_str).unwrap_or_default();
    let description = tool
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let parameters = tool
        .get("parameters")
        .map(|parameters| json_stringify(parameters, ""))
        .unwrap_or_default();
    estimate_text_tokens(&format!("{name}\n{description}\n{parameters}"))
}

/// Memory receives only headroom left inside the compaction-safe input budget,
/// capped by the caller's own memory budget.
pub fn remaining_memory_token_budget(
    compaction_threshold_tokens: f64,
    total_tokens: f64,
    requested_memory_budget_tokens: f64,
) -> f64 {
    requested_memory_budget_tokens
        .floor()
        .max(0.0)
        .min((compaction_threshold_tokens - total_tokens - 1.0).max(0.0))
}

/// Non-persisted per-request estimate with non-overlapping system/rules,
/// tools, memory and history categories.
pub fn estimate_turn_token_budget(input: &Value) -> Value {
    let system_prompt = input
        .get("systemPrompt")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let empty_tools = Vec::new();
    let tools = input
        .get("tools")
        .and_then(Value::as_array)
        .unwrap_or(&empty_tools);
    let empty_messages = Vec::new();
    let messages = input
        .get("messages")
        .and_then(Value::as_array)
        .unwrap_or(&empty_messages);

    let rules_blocks = rules_blocks_from_system_prompt(system_prompt);
    let rules_tokens: usize = rules_blocks
        .iter()
        .map(|block| estimate_text_tokens(block))
        .sum();
    let system_tokens = estimate_text_tokens(system_prompt).saturating_sub(rules_tokens);
    let tool_tokens: usize = tools.iter().map(serialized_tool_tokens).sum();
    let message_tokens: usize = messages.iter().map(estimate_pi_message_tokens).sum();
    let memory_blocks = project_memory_blocks_from_messages(messages);
    let memory_tokens: usize = memory_blocks
        .iter()
        .map(|block| estimate_text_tokens(block))
        .sum();
    let history_tokens = message_tokens.saturating_sub(memory_tokens);
    let total_tokens = system_tokens + rules_tokens + tool_tokens + memory_tokens + history_tokens;
    let policy = get_compaction_policy(
        input.get("modelId").and_then(Value::as_str),
        input.get("contextWindow").and_then(Value::as_f64),
    );
    let metrics = calculate_compaction_metrics(&policy, total_tokens as f64);

    let mut out = Map::new();
    out.insert(
        "systemTokens".to_owned(),
        number_value(system_tokens as f64),
    );
    out.insert("rulesTokens".to_owned(), number_value(rules_tokens as f64));
    out.insert("toolTokens".to_owned(), number_value(tool_tokens as f64));
    out.insert(
        "memoryTokens".to_owned(),
        number_value(memory_tokens as f64),
    );
    out.insert(
        "historyTokens".to_owned(),
        number_value(history_tokens as f64),
    );
    out.insert("totalTokens".to_owned(), number_value(total_tokens as f64));
    out.insert(
        "contextWindow".to_owned(),
        number_value(policy.context_window),
    );
    out.insert(
        "outputReserveTokens".to_owned(),
        number_value(policy.output_reserve),
    );
    out.insert(
        "effectiveInputBudgetTokens".to_owned(),
        number_value(metrics.effective_capacity),
    );
    out.insert(
        "compactionThresholdTokens".to_owned(),
        number_value(metrics.trigger_threshold_tokens),
    );
    out.insert(
        "remainingHeadroomTokens".to_owned(),
        number_value(metrics.remaining_headroom),
    );
    out.insert(
        "overCompactionThreshold".to_owned(),
        Value::Bool(metrics.is_over_threshold),
    );
    Value::Object(out)
}
