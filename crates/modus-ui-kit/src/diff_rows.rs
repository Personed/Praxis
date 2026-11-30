use dioxus::prelude::*;

fn call(handler: Option<EventHandler<MouseEvent>>, event: MouseEvent) {
    if let Some(handler) = handler {
        handler.call(event);
    }
}

/// Settled directory row in the compacted diff tree.
///
/// The host owns virtualization, collapse state, and row activation.
#[component]
pub fn DiffTreeDirRowFrame(
    name: String,
    depth: u32,
    collapsed: bool,
    on_toggle: Option<EventHandler<MouseEvent>>,
) -> Element {
    let padding_left = format!("padding-left: {}px", 12 + depth * 16);
    rsx! {
        button {
            class: "group flex h-10 w-full items-center gap-2 pr-3 text-left text-fg-muted text-sm transition-colors hover:bg-hover hover:text-fg",
            onclick: move |event| call(on_toggle, event),
            style: "{padding_left}",
            r#type: "button",
            span { class: "flex size-4 shrink-0 items-center justify-center text-fg-faint",
                if collapsed {
                    crate::icons::TablerIcon {
                        name: crate::icons::TablerGlyph::ChevronRight,
                        size: 13,
                        stroke: "1.7",
                    }
                } else {
                    crate::icons::TablerIcon {
                        name: crate::icons::TablerGlyph::ChevronDown,
                        size: 13,
                        stroke: "1.7",
                    }
                }
            }
            crate::icons::TablerIcon {
                name: crate::icons::TablerGlyph::FolderOpen,
                size: 18,
                stroke: "1.7",
                class: "toolbar-icon shrink-0",
            }
            span { class: "min-w-0 truncate", "{name}" }
        }
    }
}

/// Right-aligned per-row badge: change-type tag and/or ± line counts.
#[component]
pub fn DiffChangeMetaFrame(
    badge: Option<String>,
    added: Option<u32>,
    removed: Option<u32>,
) -> Element {
    let added = added.unwrap_or(0);
    let removed = removed.unwrap_or(0);
    let show_stats = added > 0 || removed > 0;
    rsx! {
        span { class: "flex shrink-0 items-center gap-1.5",
            if badge.as_deref() == Some("new") {
                span { class: "text-2xs text-success", "New" }
            } else if badge.as_deref() == Some("deleted") {
                span { class: "text-2xs text-danger", "Deleted" }
            } else if badge.as_deref() == Some("renamed") {
                span { class: "text-2xs text-fg-faint", "Renamed" }
            } else if badge.as_deref() == Some("copied") {
                span { class: "text-2xs text-fg-faint", "Copied" }
            }
            if show_stats {
                span { class: "flex items-center gap-1 font-mono text-xs",
                    if added > 0 {
                        span { class: "text-success", "+{added}" }
                    }
                    if removed > 0 {
                        span { class: "text-danger", "-{removed}" }
                    }
                }
            }
        }
    }
}
