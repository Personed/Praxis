use dioxus::prelude::*;
use modus_ui_contracts::retry_status_working_label;

use crate::joined_class;

/// Shared working-copy text treatment. The sweep/pulse animation itself is CSS/host
/// motion; this primitive owns the mode attribute and class contract.
#[component]
pub fn WorkingText(
    text: String,
    class: Option<String>,
    paused: Option<bool>,
    reduced_motion: Option<bool>,
) -> Element {
    let mode = if paused.unwrap_or(false) {
        "static"
    } else if reduced_motion.unwrap_or(false) {
        "pulse"
    } else {
        "sweep"
    };
    let animated_class = if mode == "static" {
        ""
    } else {
        match mode {
            "pulse" => "working-text--pulse",
            _ => "working-text--sweep",
        }
    };
    let class_name = joined_class([
        "working-text",
        animated_class,
        class.as_deref().unwrap_or(""),
    ]);
    rsx! {
        span { class: class_name, "data-working-text": mode, "{text}" }
    }
}

/// Settled retry status line. Timer updates and retry lifecycle stay in the
/// host; this frame owns the stable truncation, tooltip, tone, and working-text
/// structure for a precomputed info suffix.
#[component]
pub fn RetryStatusBarFrame(
    message: String,
    info: String,
    paused: Option<bool>,
    reduced_motion: Option<bool>,
) -> Element {
    let label = retry_status_working_label(&info);
    rsx! {
        div { class: "mb-2 rounded-md border border-hairline bg-chip/40 px-3 py-2 text-xs text-fg-muted",
            div { class: "min-w-0",
                span { class: "truncate", title: "{message}", "{message}" }
                WorkingText {
                    text: label,
                    paused,
                    reduced_motion,
                    class: "ml-2 text-fg-muted".to_string(),
                }
            }
        }
    }
}
