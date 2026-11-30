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

/// Settled live run indicator shown above the composer. The host localizes and
/// throttles `label`; this frame owns the stable non-layout-shifting DOM.
#[component]
pub fn ChatRunStatusFrame(
    label: String,
    show_activity: bool,
    on_open_activity: Option<EventHandler<MouseEvent>>,
) -> Element {
    rsx! {
        div {
            class: "pointer-events-none absolute bottom-full inset-x-0 z-20 mb-2 flex justify-center px-2",
            "data-testid": "chat-run-status-slot",
            div {
                class: "pointer-events-auto flex h-7 min-w-0 max-w-full items-center gap-2 chat-run-status pr-1 pl-2 text-xs text-fg-muted",
                "data-testid": "chat-run-status",
                role: "status",
                crate::VortexMark { class: "size-4 shrink-0".to_string() }
                span {
                    class: "min-w-0 truncate whitespace-nowrap",
                    "data-testid": "chat-run-status-label",
                    title: "{label}",
                    "{label}"
                }
                if show_activity {
                    button {
                        class: "shrink-0 rounded px-1.5 py-0.5 text-fg-faint transition-colors hover:bg-hover hover:text-fg",
                        onclick: move |event| {
                            if let Some(handler) = on_open_activity {
                                handler.call(event);
                            }
                        },
                        r#type: "button",
                        "Activity"
                    }
                }
            }
        }
    }
}

/// One in-flight child session row in the composer rail.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkingSubagentRow {
    pub id: String,
    pub task: String,
    pub activity_label: String,
}

/// Settled composer rail for in-flight child sessions. Row enter/exit motion
/// is host-bound; expansion and preview opening are reported to the host.
#[component]
pub fn WorkingSubagentBarFrame(
    items: Vec<WorkingSubagentRow>,
    expanded: bool,
    on_expanded_change: Option<EventHandler<bool>>,
    on_open: Option<EventHandler<String>>,
) -> Element {
    if items.is_empty() {
        return rsx! {};
    }
    let label = format!("{} Working", items.len());
    rsx! {
        crate::ComposerRail {
            label: rsx! { "{label}" },
            expanded,
            on_expanded_change,
            children: rsx! {
                ul { class: "flex flex-col",
                    for item in items {
                        li { key: "{item.id}",
                            button {
                                class: "group/row flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left cursor-pointer hover:bg-hover",
                                onclick: {
                                    let id = item.id.clone();
                                    move |_| {
                                        if let Some(handler) = on_open {
                                            handler.call(id.clone());
                                        }
                                    }
                                },
                                onmousedown: |event| event.prevent_default(),
                                title: "{item.task}",
                                r#type: "button",
                                crate::icons::TablerIcon {
                                    name: crate::icons::TablerGlyph::LayoutBoard,
                                    size: 14,
                                    stroke: "1.7",
                                    class: "shrink-0 text-fg-faint",
                                }
                                span { class: "min-w-0 flex-1 truncate text-sm text-fg-subtle transition-colors group-hover/row:text-fg",
                                    "{item.task}"
                                }
                                span { class: "min-w-0 max-w-[45%] shrink-0 truncate font-mono text-xs text-fg-faint transition-colors group-hover/row:text-fg-muted",
                                    "{item.activity_label}"
                                }
                            }
                        }
                    }
                }
            },
        }
    }
}
