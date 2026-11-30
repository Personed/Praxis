use dioxus::prelude::*;
use modus_ui_contracts::morphing_dialog_ids;

use crate::joined_class;

pub const MORPHING_DIALOG_CLOSE_CLASS: &str = "absolute top-3 right-3 flex size-7 items-center justify-center rounded-md text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus-ring/35";

/// Settled `MorphingDialogTrigger` for a controlled `open` state.
///
/// Toggling, the shared-layout morph (`layoutId`), and focus return are host-bound.
#[component]
pub fn MorphingDialogTriggerFrame(
    unique_id: String,
    open: bool,
    children: Element,
    class: Option<String>,
    aria_label: Option<String>,
    aria_description: Option<String>,
    title: Option<String>,
) -> Element {
    let ids = morphing_dialog_ids(&unique_id);
    rsx! {
        button {
            "aria-controls": ids.content,
            "aria-description": aria_description,
            "aria-expanded": if open { "true" } else { "false" },
            "aria-haspopup": "dialog",
            "aria-label": aria_label,
            class: joined_class(["relative cursor-pointer", class.as_deref().unwrap_or("")]),
            title,
            r#type: "button",
            style: "opacity: 1;",
            {children}
        }
    }
}

/// Settled open `MorphingDialogContainer` + `MorphingDialogContent`.
///
/// Renders nothing while closed. Portal mounting into `document.body`,
/// Escape/outside-click dismissal, initial focus, and body scroll lock stay host-bound.
#[component]
pub fn MorphingDialogFrame(
    unique_id: String,
    open: bool,
    children: Element,
    class: Option<String>,
) -> Element {
    if !open {
        return rsx! {};
    }
    let ids = morphing_dialog_ids(&unique_id);
    rsx! {
        div { class: "fixed inset-0 z-50", "data-testid": "morphing-dialog-root",
            div { class: "dialog-scrim absolute inset-0", style: "opacity: 1;" }
            div { class: "pointer-events-none absolute inset-0 flex items-center justify-center p-4",
                div { class: "pointer-events-auto",
                    div {
                        "aria-labelledby": ids.title,
                        "aria-modal": "true",
                        class: joined_class(["overflow-hidden", class.as_deref().unwrap_or("")]),
                        "data-testid": "morphing-dialog-content",
                        id: ids.content,
                        role: "dialog",
                        style: "opacity: 1;",
                        {children}
                    }
                }
            }
        }
    }
}

#[component]
pub fn MorphingDialogTitle(unique_id: String, children: Element, class: Option<String>) -> Element {
    let ids = morphing_dialog_ids(&unique_id);
    rsx! {
        div { class, id: ids.title, {children} }
    }
}

/// Close button chrome; the default glyph is `×`. Click wiring is host-bound.
#[component]
pub fn MorphingDialogClose(children: Option<Element>, class: Option<String>) -> Element {
    rsx! {
        button {
            "aria-label": "Close",
            class: joined_class([MORPHING_DIALOG_CLOSE_CLASS, class.as_deref().unwrap_or("")]),
            r#type: "button",
            if let Some(children) = children {
                {children}
            } else {
                span { "aria-hidden": "true", "×" }
            }
        }
    }
}
