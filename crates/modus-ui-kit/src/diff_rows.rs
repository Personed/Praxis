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
    let padding_left = format!("padding-left: {}px;", 12 + depth * 16);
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

const DIFF_ACTION_BUTTON_CLASS: &str = "toolbar-icon-button flex size-6 items-center justify-center rounded-md transition-colors hover:bg-active disabled:cursor-not-allowed disabled:opacity-30";

/// Settled header row for one changed file.
///
/// The host owns virtualization, preview preparation/loading IPC, clipboard,
/// tooltip runtime, mutations, event stop-propagation, and the expanded diff
/// preview. `dir`/`name` are precomputed by the shared split-path contract.
#[component]
pub fn DiffFileRowHeaderFrame(
    dir: Option<String>,
    name: String,
    display_full: bool,
    depth: u32,
    expanded: bool,
    opening: bool,
    badge: Option<String>,
    added: Option<u32>,
    removed: Option<u32>,
    icon_url: Option<String>,
    show_stage: bool,
    show_unstage: bool,
    show_discard: bool,
    untracked: bool,
    on_toggle: Option<EventHandler<MouseEvent>>,
    on_copy: Option<EventHandler<MouseEvent>>,
    on_stage: Option<EventHandler<MouseEvent>>,
    on_unstage: Option<EventHandler<MouseEvent>>,
    on_discard: Option<EventHandler<MouseEvent>>,
) -> Element {
    let row_class = crate::joined_class([
        "group/row flex h-10 w-full items-center gap-2 pr-3 text-left text-sm transition-colors",
        if expanded {
            "bg-active text-fg"
        } else {
            "text-fg-muted hover:bg-hover hover:text-fg"
        },
    ]);
    let padding_left = format!("padding-left: {}px;", 12 + depth * 16);
    let dir = dir.filter(|dir| display_full && !dir.is_empty());
    rsx! {
        div {
            class: row_class,
            style: "{padding_left}",
            button {
                class: "flex min-w-0 flex-1 items-center gap-2 text-left",
                onclick: move |event| call(on_toggle, event),
                r#type: "button",
                span { class: "flex size-4 shrink-0 items-center justify-center text-fg-faint",
                    if opening {
                        crate::icons::TablerIcon {
                            name: crate::icons::TablerGlyph::Loader2,
                            size: 13,
                            stroke: "1.7",
                            class: "animate-spin",
                        }
                    } else if expanded {
                        crate::icons::TablerIcon {
                            name: crate::icons::TablerGlyph::ChevronDown,
                            size: 13,
                            stroke: "1.7",
                        }
                    } else {
                        crate::icons::TablerIcon {
                            name: crate::icons::TablerGlyph::ChevronRight,
                            size: 13,
                            stroke: "1.7",
                        }
                    }
                }
                if let Some(icon_url) = icon_url {
                    img {
                        alt: "",
                        class: "size-[18px] shrink-0",
                        draggable: "false",
                        src: "{icon_url}",
                    }
                } else {
                    crate::icons::TablerIcon {
                        name: crate::icons::TablerGlyph::FileDiff,
                        size: 18,
                        stroke: "1.7",
                        class: "toolbar-icon shrink-0",
                    }
                }
                span { class: "min-w-0 flex-1 truncate",
                    if let Some(dir) = dir {
                        span { class: "text-fg-muted", "{dir}" }
                    }
                    span { "{name}" }
                }
                DiffChangeMetaFrame { badge, added, removed }
            }
            span { class: "flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100",
                button {
                    aria_label: "Copy path",
                    class: DIFF_ACTION_BUTTON_CLASS,
                    onclick: move |event| call(on_copy, event),
                    r#type: "button",
                    crate::icons::TablerIcon {
                        name: crate::icons::TablerGlyph::Copy,
                        size: 13,
                        stroke: "1.7",
                    }
                }
                if show_stage {
                    button {
                        aria_label: "Stage file",
                        class: DIFF_ACTION_BUTTON_CLASS,
                        onclick: move |event| call(on_stage, event),
                        r#type: "button",
                        crate::icons::TablerIcon {
                            name: crate::icons::TablerGlyph::Plus,
                            size: 13,
                            stroke: "1.7",
                        }
                    }
                }
                if show_unstage {
                    button {
                        aria_label: "Unstage file",
                        class: DIFF_ACTION_BUTTON_CLASS,
                        onclick: move |event| call(on_unstage, event),
                        r#type: "button",
                        crate::icons::TablerIcon {
                            name: crate::icons::TablerGlyph::Minus,
                            size: 13,
                            stroke: "1.7",
                        }
                    }
                }
                if show_discard {
                    button {
                        aria_label: "Discard changes",
                        class: DIFF_ACTION_BUTTON_CLASS,
                        disabled: untracked,
                        onclick: move |event| call(on_discard, event),
                        r#type: "button",
                        crate::icons::TablerIcon {
                            name: crate::icons::TablerGlyph::RotateClockwise,
                            size: 13,
                            stroke: "1.7",
                        }
                    }
                }
            }
        }
    }
}
