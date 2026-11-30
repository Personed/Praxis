//! Controlled Dioxus counterparts of settled Diff panel menu chrome.
//!
//! Menu portals, positioning, focus management, virtualization, IPC loading,
//! refresh mutations, and review dispatch stay host-owned. These frames own
//! only host-independent rows and static trigger chrome.

use dioxus::prelude::*;

use crate::{TablerGlyph, TablerIcon};

fn call(handler: Option<EventHandler<MouseEvent>>, event: MouseEvent) {
    if let Some(handler) = handler {
        handler.call(event);
    }
}

/// Compact scope selector trigger in the review toolbar.
#[component]
pub fn DiffScopeTriggerFrame(
    label: String,
    count: usize,
    loading: bool,
    on_click: Option<EventHandler<MouseEvent>>,
) -> Element {
    rsx! {
        button {
            class: "flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-fg text-sm outline-none transition-colors hover:bg-hover data-popup-open:bg-hover",
            onclick: move |event| call(on_click, event),
            r#type: "button",
            span { "{label}" }
            span { class: "rounded-full bg-chip px-1.5 py-px text-2xs text-fg-muted tabular-nums", "{count}" }
            TablerIcon {
                class: "text-fg-faint".to_string(),
                name: TablerGlyph::ChevronDown,
                size: 13,
                stroke: "1.8".to_string(),
            }
            if loading {
                span { class: "size-1.5 animate-pulse rounded-full bg-accent" }
            }
        }
    }
}

/// Right-aligned +/- totals beside the scope selector.
#[component]
pub fn DiffToolbarStatsFrame(added: u32, removed: u32) -> Element {
    rsx! {
        span { class: "flex items-center gap-1.5 font-mono text-xs tabular-nums",
            span { class: "text-success", "+{added}" }
            span { class: "text-danger", "-{removed}" }
        }
    }
}

/// Static linked-worktree chip shown beside the branch switcher.
#[component]
pub fn DiffWorktreeChipFrame(branch: String, on_back: Option<EventHandler<MouseEvent>>) -> Element {
    rsx! {
        span { class: "flex min-w-0 items-center gap-1 rounded-full bg-chip px-2 py-1 text-fg-subtle text-xs",
            span { class: "min-w-0 max-w-[180px] truncate", "worktree: {branch}" }
            button {
                class: "rounded-full px-1 text-fg-muted transition-colors hover:bg-hover hover:text-fg",
                onclick: move |event| call(on_back, event),
                r#type: "button",
                "Back"
            }
        }
    }
}

/// Generic menu action row used by the Diff overflow menu.
#[component]
pub fn DiffMenuActionFrame(
    children: Element,
    icon: Option<TablerGlyph>,
    shortcut: Option<String>,
    on_click: Option<EventHandler<MouseEvent>>,
) -> Element {
    rsx! {
        button {
            class: "flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-1.5 text-fg text-sm outline-none select-none data-highlighted:bg-hover",
            onclick: move |event| call(on_click, event),
            r#type: "button",
            if let Some(icon) = icon {
                span { class: "flex size-4 items-center justify-center",
                    TablerIcon {
                        name: icon,
                        size: 15,
                        stroke: "1.7".to_string(),
                    }
                }
            }
            span { class: "flex-1", {children} }
            if let Some(shortcut) = shortcut {
                span { class: "text-2xs text-fg-faint", "{shortcut}" }
            }
        }
    }
}

/// Checkable menu row used by scope and layout pickers.
#[component]
pub fn DiffMenuChoiceFrame(
    children: Element,
    checked: bool,
    on_click: Option<EventHandler<MouseEvent>>,
) -> Element {
    rsx! {
        button {
            class: "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-fg text-sm outline-none select-none data-highlighted:bg-hover",
            onclick: move |event| call(on_click, event),
            r#type: "button",
            span { class: "flex size-4 items-center justify-center text-accent",
                if checked {
                    TablerIcon {
                        name: TablerGlyph::Check,
                        size: 14,
                        stroke: "2".to_string(),
                    }
                }
            }
            {children}
        }
    }
}

/// Empty state row inside a scope submenu.
#[component]
pub fn DiffMenuEmptyFrame(children: Element) -> Element {
    rsx! {
        div { class: "px-2.5 py-1.5 text-fg-muted text-xs", {children} }
    }
}

/// Trigger for a nested scope submenu.
#[component]
pub fn DiffScopeSubmenuTriggerFrame(
    label: String,
    selected: bool,
    value: Option<String>,
    on_click: Option<EventHandler<MouseEvent>>,
) -> Element {
    rsx! {
        button {
            class: "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-fg text-sm outline-none select-none data-highlighted:bg-hover data-popup-open:bg-hover",
            onclick: move |event| call(on_click, event),
            r#type: "button",
            span { class: "flex size-4 items-center justify-center text-accent",
                if selected {
                    TablerIcon {
                        name: TablerGlyph::Check,
                        size: 14,
                        stroke: "2".to_string(),
                    }
                }
            }
            span { class: "flex-1", "{label}" }
            if let Some(value) = value {
                span { class: "max-w-24 truncate text-2xs text-fg-muted", "{value}" }
            }
            TablerIcon {
                name: TablerGlyph::ChevronRight,
                size: 13,
                stroke: "1.7".to_string(),
            }
        }
    }
}

/// Trigger for the compact overflow menu.
#[component]
pub fn DiffOverflowTriggerFrame(on_click: Option<EventHandler<MouseEvent>>) -> Element {
    rsx! {
        button {
            aria_label: "Changes options",
            class: "flex size-6 items-center justify-center rounded-md text-fg-faint outline-none transition-colors hover:bg-hover hover:text-fg-subtle data-popup-open:bg-hover",
            onclick: move |event| call(on_click, event),
            r#type: "button",
            TablerIcon {
                name: TablerGlyph::Dots,
                size: 16,
                stroke: "1.8".to_string(),
            }
        }
    }
}

/// Trigger for the nested layout picker.
#[component]
pub fn DiffLayoutSubmenuTriggerFrame(
    layout: String,
    on_click: Option<EventHandler<MouseEvent>>,
) -> Element {
    rsx! {
        button {
            class: "flex w-full cursor-default items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-fg text-sm outline-none select-none data-highlighted:bg-hover data-popup-open:bg-hover",
            onclick: move |event| call(on_click, event),
            r#type: "button",
            span { "Layout" }
            span { class: "flex items-center gap-1 text-fg-muted text-xs",
                "{layout}"
                TablerIcon {
                    name: TablerGlyph::ChevronRight,
                    size: 13,
                    stroke: "1.7".to_string(),
                }
            }
        }
    }
}

/// Ignore-whitespace row with the settled switch chrome.
#[component]
pub fn DiffWhitespaceToggleFrame(
    enabled: bool,
    on_click: Option<EventHandler<MouseEvent>>,
) -> Element {
    let track_class = crate::joined_class([
        "flex h-4 w-7 items-center rounded-full p-0.5 transition-colors",
        if enabled {
            "bg-accent"
        } else {
            "bg-chip-strong"
        },
    ]);
    let thumb_class = crate::joined_class([
        "size-3 rounded-full bg-white transition-transform",
        if enabled { "translate-x-3" } else { "" },
    ]);
    rsx! {
        button {
            class: "flex w-full cursor-default items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-fg text-sm outline-none select-none data-highlighted:bg-hover",
            onclick: move |event| call(on_click, event),
            r#type: "button",
            span { "Ignore Whitespace" }
            span { class: track_class,
                span { class: thumb_class }
            }
        }
    }
}

/// Commit label used inside a checkable commit choice row.
#[component]
pub fn DiffCommitChoiceContentFrame(subject: String, short_hash: String) -> Element {
    rsx! {
        span { class: "flex min-w-0 flex-col",
            span { class: "max-w-[280px] truncate", "{subject}" }
            span { class: "font-mono text-2xs text-fg-faint", "{short_hash}" }
        }
    }
}

/// Icon-only toolbar action in the review toolbar. Tooltip runtime and text
/// content stay host-owned; `aria_label` is the settled accessible name.
#[component]
pub fn DiffToolbarIconButtonFrame(
    aria_label: String,
    icon: TablerGlyph,
    pressed: Option<bool>,
    on_click: Option<EventHandler<MouseEvent>>,
) -> Element {
    rsx! {
        button {
            aria_label: aria_label,
            aria_pressed: pressed.map(|pressed| if pressed { "true" } else { "false" }),
            class: "toolbar-icon-button flex items-center justify-center rounded-md transition-colors hover:bg-hover",
            onclick: move |event| call(on_click, event),
            r#type: "button",
            TablerIcon {
                name: icon,
                size: 18,
                stroke: "1.7".to_string(),
            }
        }
    }
}

/// Branch-switcher trigger content in the review toolbar.
#[component]
pub fn DiffBranchSwitcherTriggerFrame(
    branch: Option<String>,
    on_click: Option<EventHandler<MouseEvent>>,
) -> Element {
    let branch = branch.unwrap_or_else(|| "detached".to_string());
    rsx! {
        button {
            class: "ml-1 flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-sm outline-none transition-colors hover:bg-hover data-popup-open:bg-hover",
            onclick: move |event| call(on_click, event),
            r#type: "button",
            TablerIcon {
                class: "toolbar-icon shrink-0".to_string(),
                name: TablerGlyph::GitBranch,
                size: 16,
                stroke: "1.7".to_string(),
            }
            span { class: "max-w-[150px] truncate text-fg", "{branch}" }
            TablerIcon {
                class: "toolbar-icon shrink-0".to_string(),
                name: TablerGlyph::ChevronDown,
                size: 14,
                stroke: "1.8".to_string(),
            }
        }
    }
}

/// Commit-or-push launcher button. Dialog open state and mutations stay in the host.
#[component]
pub fn DiffCommitLauncherButtonFrame(
    ahead: u32,
    disabled: bool,
    on_click: Option<EventHandler<MouseEvent>>,
) -> Element {
    let label = if ahead > 0 {
        format!("Commit or push {ahead}")
    } else {
        "Commit or push".to_string()
    };
    rsx! {
        button {
            class: "flex h-8 items-center gap-1.5 rounded-md border border-hairline bg-surface px-2.5 text-fg text-sm transition-colors hover:bg-hover disabled:opacity-40",
            disabled: disabled,
            onclick: move |event| call(on_click, event),
            r#type: "button",
            TablerIcon {
                class: "toolbar-icon".to_string(),
                name: TablerGlyph::GitCommit,
                size: 17,
                stroke: "1.7".to_string(),
            }
            "{label}"
        }
    }
}
