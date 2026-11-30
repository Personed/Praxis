use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{composer_token_content, queued_message_labels, queued_prompt_preview};

/// A prompt waiting in a chat's runtime queue (`QueuedPromptItem`).
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedPromptItem {
    pub id: String,
    pub delivery: String,
    pub text: String,
    pub image_count: u64,
}

/// One rendered row of the queued-prompt strip.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedPromptRow {
    pub id: String,
    pub content: String,
    pub attachments: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments_label: Option<String>,
    pub remove_label: String,
    pub reorder_label: String,
    pub more_actions_label: String,
}

/// Display copy of a composer context token chip.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextTokenView {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub remove_label: String,
}

/// Accessible name and tooltip of a context token's hover close button.
pub fn context_token_remove_label(label: &str) -> String {
    format!("Remove {label}")
}

/// Label, detail, mark color, and remove label for a context item.
pub fn context_token_view(item: &Value) -> ContextTokenView {
    let content = composer_token_content(item);
    let text = |key: &str| content.get(key).and_then(Value::as_str).map(str::to_string);
    let label = text("label").unwrap_or_default();
    ContextTokenView {
        remove_label: context_token_remove_label(&label),
        label,
        detail: text("detail"),
        color: text("color"),
    }
}

/// Image-count suffix of a queued row; zero images show nothing.
pub fn queued_attachments_label(count: u64) -> Option<String> {
    match count {
        0 => None,
        1 => Some("1 image".to_string()),
        count => Some(format!("{count} images")),
    }
}

/// Queue rows in arrival order, or `None` when the strip must not render.
pub fn queued_prompt_rows(items: &[QueuedPromptItem]) -> Option<Vec<QueuedPromptRow>> {
    if items.is_empty() {
        return None;
    }
    Some(
        items
            .iter()
            .map(|item| {
                let content = queued_prompt_preview(&item.text);
                let labels = queued_message_labels(&content);
                QueuedPromptRow {
                    id: item.id.clone(),
                    attachments: item.image_count,
                    attachments_label: queued_attachments_label(item.image_count),
                    remove_label: labels.remove_label,
                    reorder_label: labels.reorder_label,
                    more_actions_label: labels.more_actions_label,
                    content,
                }
            })
            .collect(),
    )
}
