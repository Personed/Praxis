//! Controlled Dioxus chrome for file-writing tool diff cards.
//!
//! Diff projection, clipboard writes, collapse motion, file-open routing, and
//! tool lifecycle remain host-owned. These frames own settled header/action
//! markup for already-projected state.

use dioxus::prelude::*;

use crate::{TablerGlyph, TablerIcon, WorkingText};

fn call(handler: Option<EventHandler<MouseEvent>>, event: MouseEvent) {
    if let Some(handler) = handler {
        handler.call(event);
    }
}

/// Static +/- totals in a completed diff card header.
#[component]
pub fn DiffToolDeltaFrame(added: u32, removed: u32) -> Element {
    rsx! {
        span { class: "flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums",
            if added > 0 {
                span { class: "text-success", "+{added}" }
            }
            if removed > 0 {
                span { class: "text-danger", "-{removed}" }
            }
        }
    }
}

/// Main file/target row of a diff tool card.
#[component]
pub fn DiffToolHeaderFrame(
    icon_url: Option<String>,
    title: String,
    file_name: String,
    done_verb: String,
    progress_label: Option<String>,
    running: bool,
    is_error: bool,
    can_open: bool,
    added: Option<u32>,
    removed: Option<u32>,
    on_open: Option<EventHandler<MouseEvent>>,
) -> Element {
    let verb_class = if is_error {
        "shrink-0 text-danger"
    } else {
        "shrink-0 text-fg-subtle"
    };
    rsx! {
        button {
            class: "flex min-w-0 flex-1 items-center gap-2 rounded-md py-0.5 text-left transition-colors duration-(--motion-duration-fast) ease-standard hover:text-fg disabled:cursor-default",
            disabled: !can_open,
            onclick: move |event| call(on_open, event),
            title: title,
            r#type: "button",
            span { class: "flex w-4 shrink-0 items-center justify-center",
                if let Some(icon_url) = icon_url {
                    img {
                        alt: "",
                        class: "size-3.5",
                        draggable: "false",
                        src: "{icon_url}",
                    }
                }
            }
            if running {
                WorkingText {
                    class: "min-w-0 truncate".to_string(),
                    text: progress_label.unwrap_or_default(),
                }
            } else {
                span { class: verb_class, "{done_verb}" }
                span { class: "min-w-0 truncate text-fg-subtle text-sm", "{file_name}" }
                if is_error {
                    span { class: "shrink-0 rounded-[4px] bg-danger/15 px-1.5 py-0.5 text-danger text-xs", "failed" }
                } else if added.is_some() || removed.is_some() {
                    DiffToolDeltaFrame {
                        added: added.unwrap_or(0),
                        removed: removed.unwrap_or(0),
                    }
                }
            }
        }
    }
}

/// Hover-revealed copy/expand controls for a completed diff card.
#[component]
pub fn DiffToolActionsFrame(
    expanded: bool,
    copied: bool,
    on_copy: Option<EventHandler<MouseEvent>>,
    on_toggle: Option<EventHandler<MouseEvent>>,
) -> Element {
    let action_class = "flex size-6 shrink-0 items-center justify-center rounded text-fg-faint opacity-0 transition-[color,background-color,opacity] duration-(--motion-duration-fast) ease-standard hover:bg-hover hover:text-fg-subtle group-hover/diff:opacity-100 group-focus-within/diff:opacity-100 focus-visible:opacity-100";
    let expand_label = if expanded {
        "Collapse diff"
    } else {
        "Expand diff"
    };
    rsx! {
        button {
            aria_label: if copied { "Copied" } else { "Copy diff" },
            class: action_class,
            onclick: move |event| call(on_copy, event),
            r#type: "button",
            TablerIcon {
                name: TablerGlyph::Copy,
                size: 13,
                stroke: "1.7".to_string(),
            }
        }
        button {
            aria_expanded: if expanded { "true" } else { "false" },
            aria_label: expand_label,
            class: action_class,
            onclick: move |event| call(on_toggle, event),
            r#type: "button",
            TablerIcon {
                class: "disclosure-chevron duration-(--motion-duration-base)".to_string(),
                name: TablerGlyph::ChevronRight,
                size: 14,
                stroke: "1.7".to_string(),
            }
        }
    }
}
