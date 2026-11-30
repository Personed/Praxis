//! Controlled Dioxus counterparts of the settled Activity panel chrome.
//!
//! Pagination, cursor merging, event subscriptions, viewport measurement,
//! scrolling, retries, projections, localization, and React integration stay in
//! the host runtime. These frames own only host-independent markup and state
//! attributes.

use dioxus::prelude::*;

use crate::{TablerGlyph, TablerIcon};

/// Borderless sidebar section that contains the full per-session execution history.
#[component]
pub fn ActivityPanelFrame(
    children: Element,
    aria_label: String,
    busy: bool,
    event_count: usize,
) -> Element {
    rsx! {
        section {
            "aria-busy": if busy { Some("true") } else { None },
            "aria-label": aria_label,
            class: "activity-panel surface-sidebar flex min-h-0 min-w-0 flex-1 flex-col",
            "data-event-count": "{event_count}",
            "data-testid": "activity-timeline",
            "data-ui-surface": "sidebar",
            div { class: "scroll-thin min-h-0 flex-1 overflow-y-auto pt-2", {children} }
        }
    }
}

/// Which compact history control is visible above the timeline.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ActivityHistoryControlKind {
    Error,
    Older,
}

/// Error retry / load-earlier control above the timeline content.
#[component]
pub fn ActivityHistoryControlFrame(
    kind: ActivityHistoryControlKind,
    label: String,
    retry_aria_label: Option<String>,
    disabled: bool,
    on_click: Option<EventHandler<MouseEvent>>,
) -> Element {
    match kind {
        ActivityHistoryControlKind::Error => rsx! {
            button {
                "aria-label": retry_aria_label.unwrap_or_else(|| label.clone()),
                class: "mx-auto flex items-center gap-1.5 rounded-md px-2.5 py-2 text-xs text-fg-muted transition-colors duration-(--motion-duration-fast) ease-standard hover:text-fg",
                "data-activity-retry": "",
                disabled: disabled,
                onclick: move |event| {
                    if let Some(handler) = on_click {
                        handler.call(event);
                    }
                },
                r#type: "button",
                TablerIcon {
                    class: "shrink-0 text-danger".to_string(),
                    name: TablerGlyph::AlertCircle,
                    size: 13,
                    stroke: "1.8".to_string(),
                }
                "{label}"
            }
        },
        ActivityHistoryControlKind::Older => rsx! {
            button {
                class: "w-full rounded-md px-3 py-2 text-xs text-fg-muted transition-colors duration-(--motion-duration-fast) ease-standard hover:text-fg",
                disabled: disabled,
                onclick: move |event| {
                    if let Some(handler) = on_click {
                        handler.call(event);
                    }
                },
                r#type: "button",
                "{label}"
            }
        },
    }
}

/// Text-free loading skeleton matching the tool-row rhythm of the first page.
#[component]
pub fn ActivitySkeletonFrame(widths: Vec<String>) -> Element {
    rsx! {
        div {
            "aria-hidden": "true",
            class: "activity-skeleton",
            "data-activity-skeleton": "",
            for width in widths {
                span {
                    class: "activity-skeleton__bar",
                    key: "{width}",
                    style: "width: {width};",
                }
            }
        }
    }
}
