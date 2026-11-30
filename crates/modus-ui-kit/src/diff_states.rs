//! Controlled Dioxus counterparts of settled Diff panel state surfaces.
//!
//! Repository detection, Git mutations, refresh scheduling, and error sources
//! stay host-owned. These frames own static/dismissible state markup.

use dioxus::prelude::*;

use crate::{EmptyStateContent, TablerGlyph, TablerIcon};

fn call(handler: Option<EventHandler<MouseEvent>>, event: MouseEvent) {
    if let Some(handler) = handler {
        handler.call(event);
    }
}

fn warning_icon() -> Element {
    rsx! {
        TablerIcon {
            class: "mt-0.5 shrink-0".to_string(),
            name: TablerGlyph::AlertTriangle,
            size: 13,
            stroke: "1.8".to_string(),
        }
    }
}

/// Dismissible file/review action error banner.
#[component]
pub fn DiffActionErrorFrame(
    message: String,
    on_dismiss: Option<EventHandler<MouseEvent>>,
) -> Element {
    rsx! {
        button {
            class: "mb-1.5 flex w-full items-start gap-2 rounded-lg bg-danger/8 px-3 py-2 text-left text-danger text-xs",
            onclick: move |event| call(on_dismiss, event),
            title: "Dismiss",
            r#type: "button",
            {warning_icon()}
            span { class: "min-w-0 flex-1 wrap-break-word", "{message}" }
        }
    }
}

/// Non-interactive merge-in-progress warning. `detail` is preformatted by the
/// host because it depends on localized/pluralized conflict-file state.
#[component]
pub fn DiffMergeWarningFrame(detail: String) -> Element {
    rsx! {
        div { class: "mb-1.5 flex items-start gap-2 rounded-lg bg-danger/8 px-3 py-2 text-danger text-xs",
            {warning_icon()}
            span { class: "min-w-0 flex-1 wrap-break-word", "Merge in progress{detail}" }
        }
    }
}

/// Hero shown when the active workspace is not a Git repository.
#[component]
pub fn DiffRepositoryEmptyFrame(
    initializing: bool,
    on_initialize: Option<EventHandler<MouseEvent>>,
) -> Element {
    rsx! {
        EmptyStateContent {
            action: rsx! {
                button {
                    class: "rounded-md border-hairline px-3 py-1.5 text-fg text-xs transition-colors hover:bg-hover disabled:opacity-50",
                    disabled: initializing,
                    onclick: move |event| call(on_initialize, event),
                    r#type: "button",
                    if initializing { "Initializing..." } else { "Initialize Repository" }
                }
            },
            class: "min-h-[360px]".to_string(),
            hint: "Use Git to track changes".to_string(),
            icon: rsx! {
                TablerIcon {
                    name: TablerGlyph::GitBranch,
                    size: 22,
                    stroke: "1.4".to_string(),
                }
            },
        }
    }
}

/// Hero shown when the selected scope has no files/commits (or no workspace).
#[component]
pub fn DiffChangesEmptyFrame(hint: String, class: Option<String>) -> Element {
    rsx! {
        EmptyStateContent {
            class: class,
            hint: hint,
            icon: rsx! {
                TablerIcon {
                    name: TablerGlyph::FileDiff,
                    size: 22,
                    stroke: "1.4".to_string(),
                }
            },
        }
    }
}
