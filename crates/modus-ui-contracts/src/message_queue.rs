//! Pure state of the generic `components/conversation/message-queue.tsx`
//! (`messageQueueModel.ts`): row copy, control state, and keyboard reorder.

use serde::{Deserialize, Serialize};

use crate::queued_attachments_label;

/// Copy shown when a `MessageQueue` has no rows.
pub const MESSAGE_QUEUE_EMPTY_LABEL: &str = "Nenhuma mensagem na fila.";

/// Delivery state of a queued message.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum QueuedMessageStatus {
    Queued,
    Sending,
}

/// One message handed to `MessageQueue` (`QueuedMessage`).
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedMessage {
    pub id: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<QueuedMessageStatus>,
}

/// Accessible names of a queued row's reorder, remove and more-actions controls.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedMessageLabels {
    pub remove_label: String,
    pub reorder_label: String,
    pub more_actions_label: String,
}

/// Rendered copy and control state of one `MessageQueue` row.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageQueueRow {
    pub id: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments_label: Option<String>,
    #[serde(flatten)]
    pub labels: QueuedMessageLabels,
    pub sending: bool,
    pub send_label: String,
    pub move_to_top_disabled: bool,
}

/// Labels for a row whose preview text is `content`.
pub fn queued_message_labels(content: &str) -> QueuedMessageLabels {
    QueuedMessageLabels {
        remove_label: format!("Remove queued message: {content}"),
        reorder_label: format!("Reorder message: {content}"),
        more_actions_label: format!("Mais ações para: {content}"),
    }
}

/// Rows in the given order; the first row cannot move to the top.
pub fn message_queue_rows(items: &[QueuedMessage]) -> Vec<MessageQueueRow> {
    items
        .iter()
        .enumerate()
        .map(|(index, item)| {
            let sending = item.status == Some(QueuedMessageStatus::Sending);
            MessageQueueRow {
                id: item.id.clone(),
                content: item.content.clone(),
                attachments_label: queued_attachments_label(item.attachments.unwrap_or(0)),
                labels: queued_message_labels(&item.content),
                sending,
                send_label: if sending {
                    "Enviando…"
                } else {
                    "Enviar agora"
                }
                .to_string(),
                move_to_top_disabled: index == 0,
            }
        })
        .collect()
}

/// Keyboard reorder: swap the row at `index` with its neighbour `direction`
/// steps away, or `None` when either position is outside the list.
pub fn move_queued_message<T: Clone>(items: &[T], index: usize, direction: i64) -> Option<Vec<T>> {
    let target = i64::try_from(index).ok()?.checked_add(direction)?;
    let target = usize::try_from(target).ok()?;
    if index >= items.len() || target >= items.len() {
        return None;
    }
    let mut next = items.to_vec();
    next.swap(index, target);
    Some(next)
}
