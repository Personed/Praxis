//! Generic queued-message list matching `components/conversation/message-queue.tsx`.
//!
//! Controlled SSR frame: callers pass the queue and receive callbacks. Row copy
//! and control state come from `modus_ui_contracts::message_queue_rows`;
//! ArrowUp/ArrowDown on an enabled reorder handle report the swapped order via
//! `move_queued_message`. Host-bound: `motion/react` row enter/exit and
//! `Reorder` drag (plus the runtime `style` it writes on `ol`/`li`), the Base UI
//! "more actions" menu popup (Copy message / Move to top) and its generated
//! trigger `id`, clipboard copy, and the preview `DOMRect` that React passes to
//! `onSendNow` (Dioxus reports the id only).

use dioxus::prelude::*;
use modus_ui_contracts::{
    MESSAGE_QUEUE_EMPTY_LABEL, QueuedMessage, message_queue_rows, move_queued_message,
};

use crate::joined_class;

pub const MESSAGE_QUEUE_CLASS: &str = "rounded-[16px] bg-card p-3 font-sans text-sm font-[450] tracking-[-0.05px] text-muted-foreground shadow-card";
pub const QUEUE_ROW_CLASS: &str =
    "group/queue-row relative flex items-center gap-2 rounded-md py-0.5";
const QUEUE_REORDER_CLASS: &str = "relative flex h-7 w-4 shrink-0 touch-none items-center justify-center rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing enabled:cursor-grab";
const QUEUE_REORDER_ICON_CLASS: &str =
    "lucide lucide-list-end absolute size-4 opacity-100 transition-opacity duration-150 ease-out";
const QUEUE_REORDER_ICON_ENABLED_CLASS: &str =
    "group-focus-within/queue-row:opacity-0 group-hover/queue-row:opacity-0";
const QUEUE_REORDER_GRIP_CLASS: &str =
    "absolute size-4 opacity-0 transition-opacity duration-150 ease-out";
const QUEUE_REORDER_GRIP_ENABLED_CLASS: &str =
    "group-focus-within/queue-row:opacity-100 group-hover/queue-row:opacity-100";
const QUEUE_PREVIEW_CLASS: &str =
    "line-clamp-2 min-w-0 flex-1 text-sm leading-5 font-[450] text-muted-foreground";
const QUEUE_ATTACHMENTS_CLASS: &str = "shrink-0 text-xs leading-5 font-[450] text-muted-foreground";
const QUEUE_EMPTY_CLASS: &str = "px-2 py-3 text-xs leading-5 font-[450] text-muted-foreground";
/// Rendered `Button` class for `variant="ghost" size="icon-sm"` after `cn` merging.
pub const QUEUE_ICON_BUTTON_CLASS: &str = "group/button inline-flex shrink-0 items-center justify-center border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50 size-7 rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-md";
/// Rendered "Enviar agora" `Button` (`variant="ghost" size="sm"` plus its
/// `className`) after `cn` merging.
pub const QUEUE_SEND_NOW_BUTTON_CLASS: &str = "group/button inline-flex shrink-0 items-center justify-center border border-transparent bg-clip-padding whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50 h-7 rounded-[min(var(--radius-md),12px)] px-2.5 pb-0.5 in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5 gap-1.5 text-sm font-[450] tracking-[-0.05px] text-muted-foreground";

fn lucide_svg(class: &'static str, body: Element) -> Element {
    rsx! {
        svg {
            xmlns: "http://www.w3.org/2000/svg",
            width: "24",
            height: "24",
            view_box: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            stroke_width: "2",
            stroke_linecap: "round",
            stroke_linejoin: "round",
            class,
            "aria-hidden": "true",
            {body}
        }
    }
}

/// Queued messages with remove, optional "send now", optional keyboard
/// reorder, and a closed "more actions" trigger (`MessageQueue`).
///
/// `on_send_now` renders the send button (disabled with "Enviando…" while a
/// row is `sending`); `on_reorder` enables the reorder handle. An empty queue
/// renders the empty-state copy under an empty list.
#[component]
pub fn MessageQueue(
    items: Vec<QueuedMessage>,
    on_remove: Option<EventHandler<String>>,
    on_send_now: Option<EventHandler<String>>,
    on_reorder: Option<EventHandler<Vec<QueuedMessage>>>,
    class: Option<String>,
) -> Element {
    let rows = message_queue_rows(&items);
    let enabled = on_reorder.is_some();
    let reorder_icon_class = joined_class([
        QUEUE_REORDER_ICON_CLASS,
        if enabled {
            QUEUE_REORDER_ICON_ENABLED_CLASS
        } else {
            ""
        },
    ]);
    let reorder_grip_class = joined_class([
        QUEUE_REORDER_GRIP_CLASS,
        if enabled {
            QUEUE_REORDER_GRIP_ENABLED_CLASS
        } else {
            ""
        },
    ]);
    let empty = rows.is_empty();
    rsx! {
        section {
            aria_label: "Queued messages",
            "data-slot": "message-queue",
            class: joined_class([MESSAGE_QUEUE_CLASS, class.as_deref().unwrap_or("")]),
            ol {
                for (index, row) in rows.into_iter().enumerate() {
                    li { key: "{row.id}", class: QUEUE_ROW_CLASS,
                        button {
                            r#type: "button",
                            disabled: !enabled,
                            aria_label: row.labels.reorder_label.clone(),
                            title: "Drag to reorder, or use Up and Down arrow keys",
                            class: QUEUE_REORDER_CLASS,
                            onkeydown: {
                                let items = items.clone();
                                move |event: KeyboardEvent| {
                                    let direction = match event.key() {
                                        Key::ArrowUp => -1,
                                        Key::ArrowDown => 1,
                                        _ => return,
                                    };
                                    event.prevent_default();
                                    if let (Some(handler), Some(next)) =
                                        (on_reorder, move_queued_message(&items, index, direction))
                                    {
                                        handler.call(next);
                                    }
                                }
                            },
                            svg {
                                xmlns: "http://www.w3.org/2000/svg",
                                width: "24",
                                height: "24",
                                view_box: "0 0 24 24",
                                fill: "none",
                                stroke: "currentColor",
                                stroke_width: "2",
                                stroke_linecap: "round",
                                stroke_linejoin: "round",
                                class: reorder_icon_class.clone(),
                                "aria-hidden": "true",
                                path { d: "M16 5H3" }
                                path { d: "M16 12H3" }
                                path { d: "M9 19H3" }
                                path { d: "m16 16-3 3 3 3" }
                                path { d: "M21 5v12a2 2 0 0 1-2 2h-6" }
                            }
                            svg {
                                class: reorder_grip_class.clone(),
                                "aria-hidden": "true",
                                width: "16",
                                height: "16",
                                view_box: "0 0 16 16",
                                fill: "currentColor",
                                for y in ["4", "8", "12"] {
                                    circle { cx: "5", cy: y, r: "1" }
                                    circle { cx: "11", cy: y, r: "1" }
                                }
                            }
                        }
                        p { class: QUEUE_PREVIEW_CLASS, "{row.content}" }
                        if let Some(label) = row.attachments_label.clone() {
                            span { class: QUEUE_ATTACHMENTS_CLASS, "{label}" }
                        }
                        div { class: "flex shrink-0 items-center gap-1",
                            if on_send_now.is_some() {
                                button {
                                    r#type: "button",
                                    "data-disabled": if row.sending { "" },
                                    tabindex: "0",
                                    disabled: row.sending,
                                    "data-slot": "button",
                                    class: QUEUE_SEND_NOW_BUTTON_CLASS,
                                    onclick: {
                                        let id = row.id.clone();
                                        move |_| {
                                            if let Some(handler) = on_send_now {
                                                handler.call(id.clone());
                                            }
                                        }
                                    },
                                    {lucide_svg(
                                        "lucide lucide-forward size-4",
                                        rsx! {
                                            path { d: "m15 17 5-5-5-5" }
                                            path { d: "M4 18v-2a4 4 0 0 1 4-4h12" }
                                        },
                                    )}
                                    "{row.send_label}"
                                }
                            }
                            button {
                                r#type: "button",
                                tabindex: "0",
                                "data-slot": "button",
                                aria_label: row.labels.remove_label.clone(),
                                class: QUEUE_ICON_BUTTON_CLASS,
                                onclick: {
                                    let id = row.id.clone();
                                    move |_| {
                                        if let Some(handler) = on_remove {
                                            handler.call(id.clone());
                                        }
                                    }
                                },
                                {lucide_svg(
                                    "lucide lucide-trash lucide-trash-2 size-4",
                                    rsx! {
                                        path { d: "M10 11v6" }
                                        path { d: "M14 11v6" }
                                        path { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" }
                                        path { d: "M3 6h18" }
                                        path { d: "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" }
                                    },
                                )}
                            }
                            button {
                                r#type: "button",
                                tabindex: "0",
                                "data-slot": "button",
                                aria_label: row.labels.more_actions_label.clone(),
                                aria_haspopup: "menu",
                                aria_expanded: "false",
                                class: QUEUE_ICON_BUTTON_CLASS,
                                {lucide_svg(
                                    "lucide lucide-ellipsis lucide-more-horizontal size-4",
                                    rsx! {
                                        circle { cx: "12", cy: "12", r: "1" }
                                        circle { cx: "19", cy: "12", r: "1" }
                                        circle { cx: "5", cy: "12", r: "1" }
                                    },
                                )}
                            }
                        }
                    }
                }
            }
            if empty {
                p { class: QUEUE_EMPTY_CLASS, "{MESSAGE_QUEUE_EMPTY_LABEL}" }
            }
        }
    }
}
