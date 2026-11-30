//! Pure files-watch, PDF refit, provider grouping, and queued-draft restore contracts.

pub fn has_live_files_watch(watch: bool, unwatch: bool, on_changed: bool) -> bool {
    watch && unwatch && on_changed
}

pub fn should_skip_pdf_refit(last_fit_width: f64, fit_width: f64, epsilon: f64) -> bool {
    last_fit_width > 0.0 && (fit_width - last_fit_width).abs() < epsilon
}

pub fn group_provider_models(
    models: &[serde_json::Value],
    labels: &serde_json::Value,
) -> Vec<serde_json::Value> {
    let enabled = models
        .iter()
        .filter(|model| model.get("enabled").and_then(serde_json::Value::as_bool) == Some(true))
        .cloned()
        .collect::<Vec<_>>();
    let thinking = models
        .iter()
        .filter(|model| {
            model.get("enabled").and_then(serde_json::Value::as_bool) != Some(true)
                && model.get("reasoning").and_then(serde_json::Value::as_bool) == Some(true)
        })
        .cloned()
        .collect::<Vec<_>>();
    let standard = models
        .iter()
        .filter(|model| {
            model.get("enabled").and_then(serde_json::Value::as_bool) != Some(true)
                && model.get("reasoning").and_then(serde_json::Value::as_bool) != Some(true)
        })
        .cloned()
        .collect::<Vec<_>>();
    [
        ("enabled", enabled),
        ("thinking", thinking),
        ("standard", standard),
    ]
    .into_iter()
    .filter(|(_, models)| !models.is_empty())
    .map(|(id, models)| {
        serde_json::json!({
            "id": id,
            "title": labels.get(format!("{id}Title")).cloned().unwrap_or(serde_json::Value::Null),
            "description": labels.get(format!("{id}Description")).cloned().unwrap_or(serde_json::Value::Null),
            "models": models,
        })
    })
    .collect()
}

pub fn restore_queued_to_draft(
    draft: &serde_json::Value,
    restored: &[serde_json::Value],
    id_base: u64,
) -> serde_json::Value {
    if restored.is_empty() {
        return draft.clone();
    }
    let mut result = draft.clone();
    let queued_text = restored
        .iter()
        .filter_map(|item| item.get("text").and_then(serde_json::Value::as_str))
        .filter(|text| !text.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let draft_value = draft
        .get("value")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let value = [queued_text.as_str(), draft_value]
        .into_iter()
        .filter(|text| !text.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut images = Vec::new();
    for (item_index, item) in restored.iter().enumerate() {
        let attachments = item
            .get("attachments")
            .and_then(serde_json::Value::as_array)
            .cloned()
            .unwrap_or_default();
        for (index, image) in attachments.iter().enumerate() {
            let mime_type = image
                .get("mimeType")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let data = image
                .get("data")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            images.push(serde_json::json!({
                "id": format!("restored-{id_base}-{item_index}-{index}"),
                "name": image.get("name").and_then(serde_json::Value::as_str).unwrap_or(&format!("image-{}", index + 1)),
                "mimeType": mime_type,
                "dataUrl": format!("data:{mime_type};base64,{data}"),
            }));
        }
    }
    if let Some(existing) = draft.get("images").and_then(serde_json::Value::as_array) {
        images.extend(existing.iter().cloned());
    }
    if let Some(parts) = draft.get("parts").and_then(serde_json::Value::as_array) {
        let mut next_parts = parts.clone();
        if !next_parts.is_empty() && !queued_text.is_empty() {
            if next_parts[0]
                .get("type")
                .and_then(serde_json::Value::as_str)
                == Some("text")
            {
                let first_text = next_parts[0]
                    .get("text")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("");
                next_parts[0]["text"] = serde_json::Value::String(
                    [queued_text.as_str(), first_text]
                        .into_iter()
                        .filter(|text| !text.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n\n"),
                );
            } else {
                next_parts.insert(
                    0,
                    serde_json::json!({ "type": "text", "text": format!("{queued_text}\n\n") }),
                );
            }
        }
        result["parts"] = serde_json::Value::Array(next_parts);
    }
    result["value"] = serde_json::Value::String(value);
    result["images"] = serde_json::Value::Array(images);
    result
}

pub fn lookup_model<'a>(
    models: &'a [serde_json::Value],
    model_id: Option<&str>,
) -> Option<&'a serde_json::Value> {
    let model_id = model_id?;
    if model_id.is_empty() || models.is_empty() {
        return None;
    }
    models
        .iter()
        .find(|model| model.get("id").and_then(serde_json::Value::as_str) == Some(model_id))
}
