//! Composer chrome leaves matching `features/composer/ContextToken.tsx`,
//! `QueuedPromptStrip.tsx` (via `components/conversation/message-queue.tsx`),
//! `ComposerDock.tsx`, and `ComposerRail.tsx`.
//!
//! These are controlled SSR primitives: callers pass the current state and
//! receive callbacks. Host-bound and intentionally absent: `motion/react`
//! playback (queue row enter/exit, `Reorder` drag, `CollapsibleMotion`
//! height/opacity animation and reduced-motion detection), the Base UI
//! "more actions" menu popup and clipboard copy, queue mutation and IPC,
//! composer width-tier measurement, and editor focus/caret ownership. The
//! settled DOM is emitted: an expanded rail renders its open collapsible body,
//! a collapsed rail renders none. Token icon assets (material file icons,
//! Tabler glyphs) are resolved by the host and passed through `icon`.

use dioxus::prelude::*;
use modus_ui_contracts::{QueuedMessage, QueuedPromptItem, context_token_view, queued_prompt_rows};
use serde_json::Value;

use crate::MessageQueue;

pub const CONTEXT_TOKEN_CLASS: &str =
    "group/token inline-flex h-6 max-w-[220px] items-center text-sm font-medium";
pub const TOKEN_CONTENT_CLASS: &str =
    "inline-flex max-w-[260px] items-center gap-1 align-[-0.15em] text-link";
pub const CONTEXT_TOKEN_REMOVE_CLASS: &str = "flex h-3.5 w-0 shrink-0 items-center justify-center overflow-hidden rounded-sm text-link/70 opacity-0 transition-[width,opacity] hover:bg-chip hover:text-link group-hover/token:ml-0.5 group-hover/token:w-3.5 group-hover/token:opacity-100";
pub const COMPOSER_DOCK_CLASS: &str = "composer-dock-shell composer-glass relative flex flex-col";
const COMPOSER_DOCK_RAILS_CLASS: &str = "composer-dock-rails relative z-0 px-2 pt-1.5 pb-0.5";
const COMPOSER_RAIL_TOGGLE_CLASS: &str =
    "group/rail flex h-full min-w-0 flex-1 items-center gap-1.5 px-1 text-left transition-colors";
const COMPOSER_RAIL_CHEVRON_CLASS: &str = "tabler-icon tabler-icon-chevron-right disclosure-chevron disclosure-chevron--tint shrink-0 text-fg-faint duration-(--motion-duration-base) group-hover/rail:text-fg-muted";
const COMPOSER_RAIL_LABEL_CLASS: &str =
    "min-w-0 truncate text-sm text-fg-muted transition-colors group-hover/rail:text-fg";
const COMPOSER_RAIL_REVIEW_CLASS: &str = "flex h-6 shrink-0 items-center rounded-md bg-chip px-2 text-xs text-fg-muted transition-colors hover:text-fg";

/// Inline token atom content (`TokenContent`): icon · label · optional detail.
#[component]
pub fn ComposerTokenContent(item: Value, icon: Option<Element>) -> Element {
    let view = context_token_view(&item);
    let style = view.color.as_ref().map(|color| format!("color: {color};"));
    rsx! {
        span { class: TOKEN_CONTENT_CLASS, style,
            span { class: "inline-flex",
                if let Some(icon) = icon {
                    {icon}
                }
            }
            span { class: "truncate", "{view.label}" }
            if let Some(detail) = view.detail {
                span { class: "shrink-0 font-normal text-fg-muted", "{detail}" }
            }
        }
    }
}

/// Composer context chip with the hover-revealed remove button (`ContextToken`).
#[component]
pub fn ContextToken(
    item: Value,
    icon: Option<Element>,
    on_remove: Option<EventHandler<MouseEvent>>,
) -> Element {
    let remove_label = context_token_view(&item).remove_label;
    rsx! {
        span { class: CONTEXT_TOKEN_CLASS,
            ComposerTokenContent { item, icon }
            button {
                aria_label: remove_label.clone(),
                class: CONTEXT_TOKEN_REMOVE_CLASS,
                title: remove_label,
                r#type: "button",
                onclick: move |event| {
                    if let Some(handler) = on_remove {
                        handler.call(event);
                    }
                },
                svg {
                    xmlns: "http://www.w3.org/2000/svg",
                    width: "10",
                    height: "10",
                    view_box: "0 0 24 24",
                    fill: "none",
                    stroke: "currentColor",
                    stroke_width: "2.1",
                    stroke_linecap: "round",
                    stroke_linejoin: "round",
                    class: "tabler-icon tabler-icon-x",
                    path { d: "M18 6l-12 12" }
                    path { d: "M6 6l12 12" }
                }
            }
        }
    }
}

/// Runtime queue above the composer (`QueuedPromptStrip` → `MessageQueue`).
///
/// Renders nothing for an empty queue. Rows keep arrival order; reordering is
/// disabled because the strip passes no reorder handler, and the "more
/// actions" trigger renders closed (`aria-expanded="false"`).
#[component]
pub fn QueuedPromptStrip(
    items: Vec<QueuedPromptItem>,
    on_remove: Option<EventHandler<String>>,
) -> Element {
    let Some(rows) = queued_prompt_rows(&items) else {
        return rsx! {};
    };
    let items = rows
        .into_iter()
        .map(|row| QueuedMessage {
            id: row.id,
            content: row.content,
            attachments: Some(row.attachments),
            status: None,
        })
        .collect::<Vec<_>>();
    rsx! {
        MessageQueue { items, on_remove }
    }
}

/// One raised surface for prompt input and compact status rails (`ComposerDock`).
///
/// No overflow clipping: slash and `@` popups open above the prompt.
#[component]
pub fn ComposerDock(rails: Option<Element>, children: Element) -> Element {
    rsx! {
        div {
            class: COMPOSER_DOCK_CLASS,
            "data-composer-surface": "true",
            "data-testid": "composer-dock",
            "data-ui-surface": "raised",
            if let Some(rails) = rails {
                div { class: COMPOSER_DOCK_RAILS_CLASS,
                    div { class: "flex flex-col gap-1", {rails} }
                }
            }
            div { class: "relative z-10 min-w-0", {children} }
        }
    }
}

/// Homogeneous composer status row (`ComposerRail`): chevron, label, optional
/// trailing actions, and an optional expand body.
///
/// The toggle is out of the tab order and cancels `mousedown` so the editor
/// keeps its caret; `on_expanded_change` receives the next expanded state.
#[component]
pub fn ComposerRail(
    label: Element,
    expanded: bool,
    on_expanded_change: Option<EventHandler<bool>>,
    trailing: Option<Element>,
    children: Option<Element>,
) -> Element {
    rsx! {
        div { class: "select-none",
            div { class: "flex h-8 items-center gap-1 px-2.5",
                button {
                    aria_expanded: if expanded { "true" } else { "false" },
                    class: COMPOSER_RAIL_TOGGLE_CLASS,
                    tabindex: "-1",
                    r#type: "button",
                    onclick: move |_| {
                        if let Some(handler) = on_expanded_change {
                            handler.call(!expanded);
                        }
                    },
                    onmousedown: |event| event.prevent_default(),
                    svg {
                        xmlns: "http://www.w3.org/2000/svg",
                        width: "13",
                        height: "13",
                        view_box: "0 0 24 24",
                        fill: "none",
                        stroke: "currentColor",
                        stroke_width: "1.8",
                        stroke_linecap: "round",
                        stroke_linejoin: "round",
                        class: COMPOSER_RAIL_CHEVRON_CLASS,
                        "data-open": if expanded { "" },
                        path { d: "M9 6l6 6l-6 6" }
                    }
                    span { class: COMPOSER_RAIL_LABEL_CLASS, {label} }
                }
                if let Some(trailing) = trailing {
                    div { class: "flex shrink-0 items-center gap-1", {trailing} }
                }
            }
            if let Some(body) = children {
                if expanded {
                    div {
                        class: "relative overflow-hidden",
                        "data-collapsible-motion": "true",
                        style: "transform-origin: top;",
                        div {
                            div { class: "border-hairline-soft border-t px-1 pt-1 pb-1.5", {body} }
                        }
                    }
                }
            }
        }
    }
}

/// Compact "Review" action used as rail trailing content (`ComposerRailReviewButton`).
#[component]
pub fn ComposerRailReviewButton(onclick: Option<EventHandler<MouseEvent>>) -> Element {
    rsx! {
        button {
            class: COMPOSER_RAIL_REVIEW_CLASS,
            tabindex: "-1",
            title: "Review the diff in the inspector",
            r#type: "button",
            onclick: move |event| {
                if let Some(handler) = onclick {
                    handler.call(event);
                }
            },
            onmousedown: |event| event.prevent_default(),
            "Review"
        }
    }
}
