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
