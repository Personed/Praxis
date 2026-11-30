//! Controlled Dioxus counterparts of Diff preview state chrome.
//!
//! Patch fetching/caching, large-file preparation, renderer preloading, theme
//! selection, and external file opening IPC stay host-owned. These frames own
//! only the settled notice/action markup around the actual diff renderer.

use dioxus::prelude::*;

use crate::{TablerGlyph, TablerIcon};

fn call(handler: Option<EventHandler<MouseEvent>>, event: MouseEvent) {
    if let Some(handler) = handler {
        handler.call(event);
    }
}

/// Shared inline notice used by unavailable, binary, oversized, and error states.
#[component]
pub fn DiffPreviewNoticeFrame(children: Element, actions: Option<Element>) -> Element {
    rsx! {
        div { class: "mx-1 mb-1 flex items-center justify-between gap-3 rounded-lg bg-code-bg px-4 py-3 text-fg-muted text-xs",
            span { {children} }
            if let Some(actions) = actions {
                {actions}
            }
        }
    }
}

/// Button that asks the host to open the file externally.
#[component]
pub fn DiffOpenFileButtonFrame(on_open: Option<EventHandler<MouseEvent>>) -> Element {
    rsx! {
        button {
            class: "rounded-md bg-hover px-2 py-1 text-fg",
            onclick: move |event| call(on_open, event),
            r#type: "button",
            "Open file"
        }
    }
}

/// Binary/truncated-file notice with optional external-open action.
#[component]
pub fn DiffFileNoticeFrame(message: String, show_open_action: bool) -> Element {
    rsx! {
        DiffPreviewNoticeFrame {
            actions: if show_open_action {
                Some(rsx! { DiffOpenFileButtonFrame {} })
            } else {
                None
            },
            TablerIcon {
                class: "mr-1.5 inline-block align-text-bottom".to_string(),
                name: TablerGlyph::FileUnknown,
                size: 14,
                stroke: "1.7".to_string(),
            }
            "{message}"
        }
    }
}

/// Large-preview gate with a host-controlled render-anyway action.
#[component]
pub fn DiffLargePreviewNoticeFrame(
    detail: String,
    busy: bool,
    on_open: Option<EventHandler<MouseEvent>>,
) -> Element {
    rsx! {
        DiffPreviewNoticeFrame {
            actions: Some(rsx! {
                button {
                    class: "rounded-md bg-hover px-2 py-1 text-fg disabled:opacity-50",
                    disabled: busy,
                    onclick: move |event| call(on_open, event),
                    r#type: "button",
                    if busy { "Preparing…" } else { "Render anyway" }
                }
            }),
            "Large diff — {detail}."
        }
    }
}
