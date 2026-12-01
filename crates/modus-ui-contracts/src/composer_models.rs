//! Remaining pure composer models: image attachment state
//! (`composerImagesModel.ts`), session model selectors
//! (`sessionModelSelectorsModel.ts`), mention editor content/seed snapshots
//! (`mentionEditorModel.ts`), and the mention/slash hook state helpers.
//!
//! Host-bound and intentionally absent: `FileReader`, id generation, paste and
//! drag handling, contenteditable DOM/caret/selection, `agent.setModel` and
//! `context.search` IPC, async cancellation, and React state.

use serde_json::{Map, Value, json};

use crate::{
    context_item_key, is_pickable_model, model_thinking_options, selectable_models,
    selected_thinking_option,
};

pub const COMPOSER_IMAGE_MIME_TYPES: [&str; 4] =
    ["image/png", "image/jpeg", "image/gif", "image/webp"];
pub const MAX_COMPOSER_IMAGES: usize = 6;
pub const MAX_COMPOSER_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
pub const MODEL_RUN_ACTIVE_ERROR: &str = "Can't change the model while a run is active.";
pub const MENTION_TOKEN_SPACER: &str = "\u{a0}";

fn str_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn find_by_id<'a>(items: &'a [Value], id: &str) -> Option<&'a Value> {
    items.iter().find(|item| str_field(item, "id") == Some(id))
}

/// Whether a pasted or dropped file is kept as a composer image.
pub fn is_accepted_composer_image_file(mime_type: &str, size: u64) -> bool {
    COMPOSER_IMAGE_MIME_TYPES.contains(&mime_type) && size <= MAX_COMPOSER_IMAGE_BYTES
}

pub fn composer_image_file_name(name: &str) -> String {
    if name.is_empty() { "image" } else { name }.to_string()
}

/// Appends newly read images, keeping at most [`MAX_COMPOSER_IMAGES`].
pub fn append_composer_images(current: &[Value], accepted: &[Value]) -> Vec<Value> {
    current
        .iter()
        .chain(accepted)
        .take(MAX_COMPOSER_IMAGES)
        .cloned()
        .collect()
}

pub fn remove_composer_image(current: &[Value], id: &str) -> Vec<Value> {
    current
        .iter()
        .filter(|image| str_field(image, "id") != Some(id))
        .cloned()
        .collect()
}

/// Edited images are re-encoded as PNG, so their extension becomes `.png`.
pub fn edited_composer_image_name(name: &str) -> String {
    match name.rfind('.') {
        Some(dot)
            if dot + 1 < name.len()
                && name[dot + 1..]
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric()) =>
        {
            format!("{}.png", &name[..dot])
        }
        _ => format!("{name}.png"),
    }
}

pub fn update_composer_image(
    current: &[Value],
    id: &str,
    data_url: &str,
    mime_type: Option<&str>,
) -> Vec<Value> {
    current
        .iter()
        .map(|image| {
            if str_field(image, "id") != Some(id) {
                return image.clone();
            }
            let mut next = image.clone();
            let name = edited_composer_image_name(str_field(image, "name").unwrap_or(""));
            if let Some(object) = next.as_object_mut() {
                object.insert("dataUrl".into(), json!(data_url));
                object.insert("mimeType".into(), json!(mime_type.unwrap_or("image/png")));
                object.insert("name".into(), json!(name));
            }
            next
        })
        .collect()
}

/// `data:image/png;base64,XXXX` → `XXXX`; without a comma the whole string.
pub fn composer_image_data_url_payload(data_url: &str) -> &str {
    &data_url[data_url.find(',').map_or(0, |comma| comma + 1)..]
}

pub fn composer_images_to_attachments(images: &[Value]) -> Vec<Value> {
    images
        .iter()
        .map(|image| {
            json!({
                "type": "image",
                "data": composer_image_data_url_payload(str_field(image, "dataUrl").unwrap_or("")),
                "mimeType": image.get("mimeType").cloned().unwrap_or(Value::Null),
                "name": image.get("name").cloned().unwrap_or(Value::Null),
            })
        })
        .collect()
}

/// Picker rows for the prompt bar: enabled, available, non-hidden models in order.
pub fn prompt_bar_models(models: &[Value]) -> Vec<Value> {
    let usable: Vec<Value> = models
        .iter()
        .filter(|model| {
            model.get("available").and_then(Value::as_bool) == Some(true)
                && model.get("enabled").and_then(Value::as_bool) == Some(true)
        })
        .cloned()
        .collect();
    selectable_models(&usable)
        .iter()
        .map(|model| {
            let tag = model
                .get("providerName")
                .filter(|value| !value.is_null())
                .or_else(|| model.get("provider"))
                .cloned()
                .unwrap_or(Value::Null);
            json!({ "key": model.get("id"), "name": model.get("name"), "tag": tag })
        })
        .collect()
}

/// Settled session model chip/effort state. `input` mirrors the TypeScript
/// `SessionModelSelectorsInput` (`sessionId`, `storedModelId`, `defaultModelId`,
/// `models`, `modelsReady`, `isRunning`, `saving`, `savedEffort`).
pub fn session_model_selectors_state(input: &Value) -> Value {
    let models: &[Value] = input
        .get("models")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice);
    let flag = |key: &str| input.get(key).and_then(Value::as_bool) == Some(true);
    let stored = str_field(input, "storedModelId").unwrap_or("");
    let default_id = str_field(input, "defaultModelId").unwrap_or("");
    let effective_id = if stored.is_empty() {
        default_id
    } else {
        stored
    };
    let blocked =
        flag("modelsReady") && !effective_id.is_empty() && !is_pickable_model(models, effective_id);
    let effective = find_by_id(models, effective_id);
    let options = match effective {
        Some(model) if !blocked => model_thinking_options(model),
        _ => Vec::new(),
    };
    let saved = input.get("savedEffort").filter(|saved| {
        str_field(saved, "sessionId") == str_field(input, "sessionId")
            && str_field(saved, "modelId") == Some(effective_id)
    });
    let saved_option = saved.and_then(|saved| {
        options
            .iter()
            .find(|option| option.get("value") == saved.get("value"))
            .cloned()
    });
    let default_name = find_by_id(models, default_id)
        .and_then(|model| model.get("name").and_then(Value::as_str))
        .unwrap_or(default_id);
    let label = if blocked || effective_id.is_empty() {
        json!({ "kind": "pick" })
    } else if !stored.is_empty() {
        let name = effective
            .and_then(|model| model.get("name").and_then(Value::as_str))
            .unwrap_or(stored);
        json!({ "kind": "model", "name": name })
    } else {
        json!({ "kind": "default", "name": default_name })
    };
    let selected = saved_option.or_else(|| effective.map(selected_thinking_option));
    let effort = selected
        .as_ref()
        .and_then(|option| option.get("value"))
        .filter(|value| !value.is_null())
        .cloned();
    let mut state = Map::new();
    state.insert("effectiveId".into(), json!(effective_id));
    state.insert("label".into(), label);
    let efforts = if options.len() > 1 {
        options
    } else {
        Vec::new()
    };
    state.insert("efforts".into(), Value::Array(efforts));
    if let Some(effort) = effort {
        state.insert("effort".into(), effort);
    }
    state.insert(
        "disabled".into(),
        json!(flag("isRunning") || flag("saving")),
    );
    state.insert("runningReason".into(), json!(flag("isRunning")));
    state.insert("blocked".into(), json!(blocked || flag("saving")));
    Value::Object(state)
}

/// `agent.setModel` payload; an empty variant keeps the model's own effort.
pub fn session_model_save_request(
    session_id: &str,
    model: &str,
    thinking_variant: Option<&str>,
) -> Value {
    let mut request = json!({ "sessionId": session_id, "model": model });
    if let Some(variant) = thinking_variant.filter(|variant| !variant.is_empty()) {
        request["thinkingVariant"] = json!(variant);
    }
    request
}

/// Effort remembered after a successful save; saving only a model forgets it.
pub fn saved_session_effort(
    session_id: &str,
    model: &str,
    thinking_variant: Option<&str>,
) -> Option<Value> {
    thinking_variant
        .filter(|variant| !variant.is_empty())
        .map(|variant| json!({ "sessionId": session_id, "modelId": model, "value": variant }))
}

/// Whether the backend's mid-run rejection is shown as the localized running reason.
pub fn is_model_run_active_error(message: &str) -> bool {
    message.contains(MODEL_RUN_ACTIVE_ERROR)
}

/// Non-breaking spaces (token spacers, browser-inserted) read as plain spaces.
pub fn normalize_mention_editor_text(text: &str) -> String {
    text.replace('\u{a0}', " ")
}

fn push_mention_text(value: &str, text: &mut String, parts: &mut Vec<Value>) {
    let normalized = normalize_mention_editor_text(value);
    if normalized.is_empty() {
        return;
    }
    text.push_str(&normalized);
    match parts.last_mut() {
        Some(last) if str_field(last, "type") == Some("text") => {
            let merged = format!("{}{normalized}", str_field(last, "text").unwrap_or(""));
            *last = json!({ "type": "text", "text": merged });
        }
        _ => parts.push(json!({ "type": "text", "text": normalized })),
    }
}

/// Plain text (tokens excluded, breaks become newlines) plus tokens and merged
/// text parts, from host-flattened editor nodes (`text`/`break`/`context`/`skill`).
pub fn read_mention_editor_nodes(nodes: &[Value]) -> Value {
    let mut text = String::new();
    let mut items = Vec::new();
    let mut skills = Vec::new();
    let mut parts: Vec<Value> = Vec::new();
    for node in nodes {
        match str_field(node, "type") {
            Some("text") => {
                push_mention_text(str_field(node, "text").unwrap_or(""), &mut text, &mut parts);
            }
            Some("break") => push_mention_text("\n", &mut text, &mut parts),
            Some("context") => {
                let item = node.get("item").cloned().unwrap_or(Value::Null);
                items.push(item.clone());
                parts.push(json!({ "type": "context", "item": item }));
            }
            _ => {
                let skill = node.get("skill").cloned().unwrap_or(Value::Null);
                skills.push(skill.clone());
                parts.push(json!({ "type": "skill", "skill": skill }));
            }
        }
    }
    json!({ "text": text, "items": items, "skills": skills, "parts": parts })
}

fn json_string(value: &str) -> String {
    Value::String(value.to_string()).to_string()
}

fn skill_key(skill: &Value) -> String {
    str_field(skill, "path").unwrap_or("").to_string()
}

fn json_string_list(keys: impl Iterator<Item = String>) -> String {
    let keys: Vec<String> = keys.map(|key| json_string(&key)).collect();
    format!("[{}]", keys.join(","))
}

/// Identity of flat editor content; byte-equal to the TypeScript `JSON.stringify`.
pub fn mention_editor_snapshot(text: &str, items: &[Value], skills: &[Value]) -> String {
    format!(
        "{{\"text\":{},\"items\":{},\"skills\":{}}}",
        json_string(text),
        json_string_list(
            items
                .iter()
                .map(|item| context_item_key(item).unwrap_or_default())
        ),
        json_string_list(skills.iter().map(skill_key)),
    )
}

/// Identity of ordered editor parts; tokens compare by key, text parts verbatim.
pub fn mention_editor_parts_snapshot(parts: &[Value]) -> String {
    let parts: Vec<String> = parts
        .iter()
        .map(|part| match str_field(part, "type") {
            Some("context") => {
                let key = part
                    .get("item")
                    .and_then(context_item_key)
                    .unwrap_or_default();
                format!("{{\"type\":\"context\",\"key\":{}}}", json_string(&key))
            }
            Some("skill") => {
                let key = part.get("skill").map(skill_key).unwrap_or_default();
                format!("{{\"type\":\"skill\",\"key\":{}}}", json_string(&key))
            }
            _ => format!(
                "{{\"type\":\"text\",\"text\":{}}}",
                json_string(str_field(part, "text").unwrap_or(""))
            ),
        })
        .collect();
    format!("[{}]", parts.join(","))
}

fn seed_list<'a>(seed: &'a Value, key: &str) -> &'a [Value] {
    seed.get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn seed_parts(seed: &Value) -> Option<&[Value]> {
    seed.get("parts")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
}

/// Snapshot of controlled props (`value`, `contextItems`, `skills`, optional
/// `parts`); ordered parts win over flat value/items/skills.
pub fn mention_editor_seed_snapshot(seed: &Value) -> String {
    match seed_parts(seed) {
        Some(parts) => mention_editor_parts_snapshot(parts),
        None => mention_editor_snapshot(
            str_field(seed, "value").unwrap_or(""),
            seed_list(seed, "contextItems"),
            seed_list(seed, "skills"),
        ),
    }
}

/// Whether controlled props differ from the last content the editor emitted or seeded.
pub fn should_reseed_mention_editor(next: &str, last: &str, last_parts: &str) -> bool {
    next != last && next != last_parts
}

/// DOM nodes to seed from controlled props. Each token is followed by a
/// non-breaking spacer; without ordered parts, tokens lead and the value follows.
pub fn mention_editor_seed_nodes(seed: &Value) -> Vec<Value> {
    let spacer = json!({ "type": "text", "text": MENTION_TOKEN_SPACER });
    let mut nodes = Vec::new();
    if let Some(parts) = seed_parts(seed) {
        for part in parts {
            match str_field(part, "type") {
                Some("context") => {
                    nodes.push(json!({ "type": "context", "item": part.get("item") }));
                    nodes.push(spacer.clone());
                }
                Some("skill") => {
                    nodes.push(json!({ "type": "skill", "skill": part.get("skill") }));
                    nodes.push(spacer.clone());
                }
                _ => nodes.push(json!({ "type": "text", "text": part.get("text") })),
            }
        }
        return nodes;
    }
    for item in seed_list(seed, "contextItems") {
        nodes.push(json!({ "type": "context", "item": item }));
        nodes.push(spacer.clone());
    }
    for skill in seed_list(seed, "skills") {
        nodes.push(json!({ "type": "skill", "skill": skill }));
        nodes.push(spacer.clone());
    }
    if let Some(value) = str_field(seed, "value").filter(|value| !value.is_empty()) {
        nodes.push(json!({ "type": "text", "text": value }));
    }
    nodes
}

/// Plain-text offset where replacing `replace_len` chars before the caret starts.
pub fn mention_replace_start(text_before_caret_len: i64, replace_len: i64) -> i64 {
    (text_before_caret_len - replace_len).max(0)
}

/// Locates a plain-text offset among non-token text nodes given their UTF-16
/// lengths; a boundary offset resolves to the end of the earlier node.
pub fn mention_text_position(text_node_lengths: &[i64], target: i64) -> Option<(usize, i64)> {
    let mut seen = 0;
    for (index, length) in text_node_lengths.iter().enumerate() {
        if target <= seen + length {
            return Some((index, (target - seen).max(0)));
        }
        seen += length;
    }
    None
}

/// Context search for the open @ menu; `None` while the menu cannot search.
pub fn mention_search_request(input: &Value) -> Option<Value> {
    let workspace_id = str_field(input, "workspaceId").filter(|id| !id.is_empty())?;
    let cwd = str_field(input, "cwd").filter(|cwd| !cwd.is_empty())?;
    if input.get("ready").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let view = str_field(input, "view").unwrap_or("root");
    let mut request = json!({
        "workspaceId": workspace_id,
        "cwd": cwd,
        "query": input.get("query").cloned().unwrap_or(json!("")),
    });
    if view != "root" {
        request["kind"] = json!(if view == "past-chat" {
            "past-chat"
        } else if view == "terminal" {
            "terminal"
        } else {
            "file"
        });
    }
    Some(request)
}

/// True when Backspace on an empty query should pop back to the @ menu root.
pub fn is_mention_category_root(view: &str, query: &str) -> bool {
    view != "root" && query.is_empty()
}

/// Keeps the slash highlight on an existing row; an empty list highlights 0.
pub fn clamp_slash_active_index(index: i64, count: i64) -> i64 {
    index.min((count - 1).max(0))
}
