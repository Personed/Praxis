use dioxus::prelude::*;

use crate::joined_class;

/// Settled single-lane commit graph marker used by the All commits rows.
///
/// The continuous rail and merge/head geometry are static; virtualization,
/// commit loading, row expansion, and diff IPC remain host-bound.
#[component]
pub fn CommitGraphLane(is_first: bool, is_last: bool, is_head: bool, is_merge: bool) -> Element {
    let node_class = if is_merge {
        "relative z-1 size-[7px] rotate-45 border border-link bg-panel".to_string()
    } else {
        joined_class([
            "relative z-1 rounded-full bg-link",
            if is_head {
                "size-[7px] ring-2 ring-link/25 ring-offset-1 ring-offset-panel"
            } else {
                "size-[6px]"
            },
        ])
    };
    rsx! {
        span {
            "aria-hidden": "true",
            class: "relative flex h-full w-4 shrink-0 items-center justify-center self-stretch",
            if !is_first {
                span { class: "absolute inset-x-0 top-0 bottom-1/2 mx-auto w-px bg-link/55" }
            }
            if !is_last {
                span { class: "absolute inset-x-0 top-1/2 bottom-0 mx-auto w-px bg-link/55" }
            }
            span { class: node_class }
        }
    }
}

fn call(handler: Option<EventHandler<MouseEvent>>, event: MouseEvent) {
    if let Some(handler) = handler {
        handler.call(event);
    }
}

/// Settled header row for one commit in the dense All-commits list.
///
/// `title` is precomputed by the host because it includes localized/commit
/// metadata. Loading and rendering the changed-file expansion stay host-bound.
#[component]
pub fn CommitRowHeaderFrame(
    subject: String,
    author: String,
    title: String,
    expanded: bool,
    is_first: bool,
    is_last: bool,
    is_head: bool,
    is_merge: bool,
    branch: Option<String>,
    has_remote: bool,
    first_tag: Option<String>,
    on_toggle: Option<EventHandler<MouseEvent>>,
) -> Element {
    let row_class = joined_class([
        "group flex h-8 w-full items-center gap-2 px-3 text-left transition-colors",
        if expanded {
            "bg-active"
        } else {
            "hover:bg-hover"
        },
    ]);
    let chevron_class = joined_class([
        "w-3.5 shrink-0 text-fg-faint transition-opacity",
        if expanded {
            "opacity-100"
        } else {
            "opacity-0 group-hover:opacity-100"
        },
    ]);
    let branch = if is_head { branch } else { None };
    let first_tag = if is_head { None } else { first_tag };
    rsx! {
        button {
            class: row_class,
            onclick: move |event| call(on_toggle, event),
            title: "{title}",
            r#type: "button",
            CommitGraphLane {
                is_first,
                is_last,
                is_head,
                is_merge,
            }
            span { class: "flex min-w-0 flex-1 items-baseline gap-2 text-[12.5px] leading-none",
                span { class: "min-w-0 truncate text-fg", "{subject}" }
                span { class: "shrink-0 text-fg-muted", "{author}" }
            }
            span { class: "flex shrink-0 items-center gap-1.5",
                if let Some(branch) = branch {
                    span { class: "inline-flex items-center gap-0.5 rounded-sm bg-link/12 px-1 py-px text-2xs text-link",
                        crate::icons::TablerIcon {
                            name: crate::icons::TablerGlyph::GitBranch,
                            size: 11,
                            stroke: "1.8",
                        }
                        "{branch}"
                    }
                }
                if is_head && has_remote {
                    crate::icons::TablerIcon {
                        name: crate::icons::TablerGlyph::Cloud,
                        size: 13,
                        stroke: "1.6",
                        class: "text-fg-subtle",
                    }
                }
                if let Some(tag) = first_tag {
                    span { class: "rounded-sm bg-hover px-1 py-px font-mono text-2xs text-fg-subtle",
                        "{tag}"
                    }
                }
                span { class: chevron_class,
                    if expanded {
                        crate::icons::TablerIcon {
                            name: crate::icons::TablerGlyph::ChevronDown,
                            size: 12,
                            stroke: "1.7",
                        }
                    } else {
                        crate::icons::TablerIcon {
                            name: crate::icons::TablerGlyph::ChevronRight,
                            size: 12,
                            stroke: "1.7",
                        }
                    }
                }
            }
        }
    }
}
