//! Pure composer draft construction and design-event prompt projection contracts.

use crate::agent_events::json_set;
use crate::composer_input::{context_item_key, message_from_parts};

fn json_array(value: Option<&serde_json::Value>) -> Vec<serde_json::Value> {
    value
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn json_object(value: &serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn draft_parts_or_default(draft: &serde_json::Value) -> Vec<serde_json::Value> {
    if let Some(parts) = draft.get("parts").and_then(serde_json::Value::as_array) {
        return parts.clone();
    }
    let mut parts = json_array(draft.get("contextItems"))
        .into_iter()
        .map(|item| serde_json::json!({ "type": "context", "item": item }))
        .collect::<Vec<_>>();
    let value = draft
        .get("value")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if !value.is_empty() {
        parts.push(serde_json::json!({ "type": "text", "text": format!("{value}\n") }));
    }
    parts
}

fn set_json_key(
    value: &serde_json::Value,
    key: &str,
    item: serde_json::Value,
) -> serde_json::Value {
    let mut out = json_object(value);
    out.insert(key.to_string(), item);
    serde_json::Value::Object(out)
}

pub fn create_empty_chat_composer_draft() -> serde_json::Value {
    serde_json::json!({
        "value": "",
        "images": [],
        "selectedSkills": [],
        "contextItems": [],
        "mode": "build",
    })
}

pub fn add_context_item_to_draft(
    draft: &serde_json::Value,
    item: &serde_json::Value,
) -> serde_json::Value {
    let Some(key) = context_item_key(item) else {
        return draft.clone();
    };
    let context_items = json_array(draft.get("contextItems"));
    if context_items
        .iter()
        .any(|context_item| context_item_key(context_item).as_deref() == Some(key.as_str()))
    {
        return draft.clone();
    }
    let mut next_items = context_items;
    next_items.push(item.clone());
    let mut parts = draft_parts_or_default(draft);
    parts.push(serde_json::json!({ "type": "context", "item": item }));
    let out = set_json_key(draft, "contextItems", serde_json::Value::Array(next_items));
    set_json_key(&out, "parts", serde_json::Value::Array(parts))
}

pub fn add_design_annotation_to_draft(
    draft: &serde_json::Value,
    event: &serde_json::Value,
) -> serde_json::Value {
    let annotation = event
        .get("annotation")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let annotation_id = annotation
        .get("id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let item = serde_json::json!({ "type": "design-annotation", "annotation": annotation });
    let context_items = json_array(draft.get("contextItems"));
    let exists = context_items.iter().any(|context_item| {
        context_item.get("type").and_then(serde_json::Value::as_str) == Some("design-annotation")
            && context_item
                .get("annotation")
                .and_then(|annotation| annotation.get("id"))
                .and_then(serde_json::Value::as_str)
                == Some(annotation_id)
    });
    let next_context_items = if exists {
        context_items.clone()
    } else {
        let mut items = context_items.clone();
        items.push(item.clone());
        items
    };
    let images = json_array(draft.get("images"));
    let screenshot = annotation
        .get("screenshotDataUrl")
        .and_then(serde_json::Value::as_str);
    let image_exists = images
        .iter()
        .any(|image| image.get("id").and_then(serde_json::Value::as_str) == Some(annotation_id));
    let next_images = if screenshot.is_some() && !image_exists {
        let mut next = images;
        next.push(serde_json::json!({
            "id": annotation_id,
            "name": format!("{}.png", annotation.get("label").and_then(serde_json::Value::as_str).unwrap_or("")),
            "mimeType": "image/png",
            "dataUrl": screenshot.unwrap_or(""),
        }));
        next
    } else {
        images
    };
    let text = annotation
        .get("seedText")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let draft_value = draft
        .get("value")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let next_value = if let Some(text) = text {
        if draft_value.trim().is_empty() {
            text.to_string()
        } else {
            format!("{}\n{}", draft_value.trim_end(), text)
        }
    } else {
        draft_value.to_string()
    };
    let next_parts = if exists {
        json_array(draft.get("parts"))
    } else {
        let mut parts = draft_parts_or_default(draft);
        parts.push(serde_json::json!({ "type": "context", "item": item }));
        if let Some(text) = text {
            parts.push(serde_json::json!({ "type": "text", "text": text }));
        }
        parts
    };
    let mut out = json_object(draft);
    out.insert(
        "contextItems".to_string(),
        serde_json::Value::Array(next_context_items),
    );
    out.insert("images".to_string(), serde_json::Value::Array(next_images));
    out.insert("value".to_string(), serde_json::Value::String(next_value));
    if exists {
        if let Some(parts) = draft.get("parts") {
            out.insert("parts".to_string(), parts.clone());
        } else {
            out.remove("parts");
        }
    } else {
        out.insert("parts".to_string(), serde_json::Value::Array(next_parts));
    }
    serde_json::Value::Object(out)
}

fn find_design_part_item<'a>(
    element_id: &str,
    index: usize,
    candidates: &'a [serde_json::Value],
) -> Option<&'a serde_json::Value> {
    let multi_id = format!("{element_id}:{index}");
    let single_id = if index == 0 { element_id } else { "" };
    candidates.iter().find(|candidate| {
        let id = candidate
            .get("element")
            .and_then(|element| element.get("id"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        id == multi_id || (!single_id.is_empty() && id == single_id)
    })
}

pub fn add_design_element_to_draft(
    draft: &serde_json::Value,
    event: &serde_json::Value,
) -> serde_json::Value {
    let element = event
        .get("element")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let source_elements = element
        .get("elements")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_else(|| vec![element.clone()]);
    let referenced_indices: Vec<usize> = if let Some(content_parts) = element
        .get("contentParts")
        .and_then(serde_json::Value::as_array)
    {
        let mut indices = Vec::new();
        for part in content_parts {
            if part.get("type").and_then(serde_json::Value::as_str) != Some("element") {
                continue;
            }
            let Some(index) = part
                .get("index")
                .and_then(serde_json::Value::as_u64)
                .map(|index| index as usize)
            else {
                continue;
            };
            if !indices.contains(&index) && source_elements.get(index).is_some() {
                indices.push(index);
            }
        }
        indices
    } else {
        (0..source_elements.len()).collect()
    };

    let element_id = element
        .get("id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let has_multiple_sources = element
        .get("elements")
        .and_then(serde_json::Value::as_array)
        .is_some_and(|elements| !elements.is_empty());
    let mut design_items = Vec::new();
    if has_multiple_sources {
        for (position, source_index) in referenced_indices.iter().enumerate() {
            let Some(part) = source_elements.get(*source_index) else {
                continue;
            };
            let mut projected = json_object(part);
            projected.insert(
                "id".to_string(),
                serde_json::Value::String(format!("{element_id}:{source_index}")),
            );
            for key in ["tabId", "url"] {
                if let Some(value) = element.get(key) {
                    projected.insert(key.to_string(), value.clone());
                }
            }
            if position == 0 && referenced_indices.len() > 1 {
                let nested = referenced_indices
                    .iter()
                    .filter_map(|item_index| source_elements.get(*item_index).cloned())
                    .collect::<Vec<_>>();
                projected.insert("elements".to_string(), serde_json::Value::Array(nested));
            }
            if position == 0 {
                if let Some(screenshot) = element.get("screenshotDataUrl") {
                    projected.insert("screenshotDataUrl".to_string(), screenshot.clone());
                }
            }
            design_items.push(serde_json::json!({
                "type": "design-element",
                "element": serde_json::Value::Object(projected),
            }));
        }
    } else if !referenced_indices.is_empty() {
        design_items.push(serde_json::json!({
            "type": "design-element",
            "element": element.clone(),
        }));
    }

    let context_items = json_array(draft.get("contextItems"));
    let existing_ids: std::collections::HashSet<String> = context_items
        .iter()
        .filter(|item| {
            item.get("type").and_then(serde_json::Value::as_str) == Some("design-element")
        })
        .filter_map(|item| {
            item.get("element")
                .and_then(|element| element.get("id"))
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        })
        .collect();
    let item_id = |item: &serde_json::Value| {
        item.get("element")
            .and_then(|element| element.get("id"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let inserted_items = design_items
        .iter()
        .filter(|item| !existing_ids.contains(&item_id(item)))
        .cloned()
        .collect::<Vec<_>>();
    let mut next_context_items = context_items.clone();
    next_context_items.extend(inserted_items.iter().cloned());

    let images = json_array(draft.get("images"));
    let screenshot = element
        .get("screenshotDataUrl")
        .and_then(serde_json::Value::as_str);
    let image_exists = images
        .iter()
        .any(|image| image.get("id").and_then(serde_json::Value::as_str) == Some(element_id));
    let next_images = if screenshot.is_some() && !image_exists {
        let mut next = images;
        next.push(serde_json::json!({
            "id": element_id,
            "name": format!("{}.png", element.get("label").and_then(serde_json::Value::as_str).unwrap_or("")),
            "mimeType": "image/png",
            "dataUrl": screenshot.unwrap_or(""),
        }));
        next
    } else {
        images
    };

    let text = event
        .get("seedText")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let draft_value = draft
        .get("value")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let next_value = if let Some(text) = text {
        if draft_value.trim().is_empty() {
            text.to_string()
        } else {
            format!("{}\n{}", draft_value.trim_end(), text)
        }
    } else {
        draft_value.to_string()
    };

    let design_parts = element
        .get("contentParts")
        .and_then(serde_json::Value::as_array)
        .map(|content_parts| {
            let mut parts = Vec::new();
            for part in content_parts {
                match part.get("type").and_then(serde_json::Value::as_str) {
                    Some("text") => {
                        let text = part
                            .get("text")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("");
                        if !text.is_empty() {
                            parts.push(serde_json::json!({ "type": "text", "text": text }));
                        }
                    }
                    Some("element") => {
                        let Some(index) = part
                            .get("index")
                            .and_then(serde_json::Value::as_u64)
                            .map(|index| index as usize)
                        else {
                            continue;
                        };
                        let item = find_design_part_item(element_id, index, &inserted_items)
                            .or_else(|| find_design_part_item(element_id, index, &design_items))
                            .or_else(|| {
                                if index == 0 {
                                    inserted_items.first().or_else(|| design_items.first())
                                } else {
                                    None
                                }
                            });
                        if let Some(item) = item {
                            parts.push(serde_json::json!({ "type": "context", "item": item }));
                        }
                    }
                    _ => {}
                }
            }
            parts
        });
    let next_parts = if design_parts.as_ref().is_some_and(|parts| !parts.is_empty()) {
        let mut parts = draft_parts_or_default(draft);
        parts.extend(design_parts.unwrap_or_default());
        Some(parts)
    } else {
        draft
            .get("parts")
            .and_then(serde_json::Value::as_array)
            .cloned()
    };

    let mut out = json_object(draft);
    out.insert(
        "contextItems".to_string(),
        serde_json::Value::Array(next_context_items),
    );
    out.insert("images".to_string(), serde_json::Value::Array(next_images));
    out.insert("value".to_string(), serde_json::Value::String(next_value));
    if let Some(parts) = next_parts {
        out.insert("parts".to_string(), serde_json::Value::Array(parts));
    } else {
        out.remove("parts");
    }
    serde_json::Value::Object(out)
}

pub fn design_event_to_prompt_input(event: &serde_json::Value) -> serde_json::Value {
    let draft =
        if event.get("type").and_then(serde_json::Value::as_str) == Some("browser.design-select") {
            add_design_element_to_draft(&create_empty_chat_composer_draft(), event)
        } else {
            add_design_annotation_to_draft(&create_empty_chat_composer_draft(), event)
        };
    let parts = draft.get("parts").and_then(serde_json::Value::as_array);
    let has_inline_text = parts.is_some_and(|parts| {
        parts.iter().any(|part| {
            part.get("type").and_then(serde_json::Value::as_str) == Some("text")
                && !part
                    .get("text")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .is_empty()
        })
    });
    let draft_value = draft
        .get("value")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let images = json_array(draft.get("images"));
    let message = if !draft_value.trim().is_empty() || has_inline_text {
        message_from_parts(parts.map(Vec::as_slice), draft_value.trim())
    } else if !images.is_empty() {
        "See the selected design context.".to_string()
    } else {
        "Use the selected design context.".to_string()
    };
    let attachments = images
        .iter()
        .map(|image| {
            let data_url = image
                .get("dataUrl")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let data_start = data_url.find(',').map(|index| index + 1).unwrap_or(0);
            serde_json::json!({
                "type": "image",
                "data": &data_url[data_start..],
                "mimeType": image.get("mimeType").cloned().unwrap_or(serde_json::Value::Null),
                "name": image.get("name").cloned().unwrap_or(serde_json::Value::Null),
            })
        })
        .collect::<Vec<_>>();
    let mut out = serde_json::json!({
        "message": message,
        "context": draft.get("contextItems").cloned().unwrap_or_else(|| serde_json::json!([])),
        "mode": draft.get("mode").cloned().unwrap_or_else(|| serde_json::json!("build")),
    });
    if !attachments.is_empty() {
        out = json_set(&out, "attachments", serde_json::Value::Array(attachments));
    }
    out
}
