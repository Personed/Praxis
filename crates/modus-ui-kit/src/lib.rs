//! Rust-native UI primitives for Praxis renderer plugins.
//!
//! This crate is the Dioxus counterpart of the smallest React design-system
//! leaves. Components intentionally accept plain data and render semantic HTML;
//! host integration, clipboard actions, tooltips, and motion are supplied by UI
//! contribution plugins rather than hidden inside these primitives.

use dioxus::prelude::*;

fn joined_class(parts: impl IntoIterator<Item = impl AsRef<str>>) -> String {
    parts
        .into_iter()
        .map(|part| part.as_ref().trim().to_string())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Shared surface color/backdrop primitive; glass is reserved for elevated overlays.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SurfaceTone {
    App,
    Sidebar,
    Main,
    Raised,
    Glass,
}

impl SurfaceTone {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::App => "app",
            Self::Sidebar => "sidebar",
            Self::Main => "main",
            Self::Raised => "raised",
            Self::Glass => "glass",
        }
    }

    pub fn class(self) -> &'static str {
        match self {
            Self::App => "surface-app",
            Self::Sidebar => "surface-sidebar",
            Self::Main => "surface-main",
            Self::Raised => "surface-raised",
            Self::Glass => "surface-glass",
        }
    }
}

/// Shared surface primitive matching `Surface.tsx` semantics.
#[component]
pub fn Surface(children: Element, tone: Option<SurfaceTone>, class: Option<String>) -> Element {
    let tone = tone.unwrap_or(SurfaceTone::Main);
    let class_name = joined_class([
        "modus-surface",
        tone.class(),
        class.as_deref().unwrap_or(""),
    ]);
    rsx! {
        div {
            class: class_name,
            "data-surface": tone.as_str(),
            {children}
        }
    }
}

/// Panel title row with optional trailing actions, matching `PanelHeader`.
#[component]
pub fn PanelHeader(title: String, children: Option<Element>) -> Element {
    rsx! {
        div { class: "flex h-9 shrink-0 items-center justify-between px-3",
            h2 { class: "text-sm font-normal text-fg-subtle", "{title}" }
            if let Some(actions) = children {
                {actions}
            }
        }
    }
}

/// Shared toolbar icon button matching `ToolbarButton.tsx` classes and state.
///
/// Tooltip/portal behavior is intentionally supplied by the host UI plugin;
/// this primitive owns the button semantics, hit area classes, active/disabled
/// visuals, and click event wiring.
#[component]
pub fn ToolbarButton(
    children: Element,
    label: String,
    active: Option<bool>,
    disabled: Option<bool>,
    pressed: Option<bool>,
    onclick: Option<EventHandler<MouseEvent>>,
) -> Element {
    let active = active.unwrap_or(false);
    let disabled = disabled.unwrap_or(false);
    let class_name = joined_class([
        "toolbar-icon-button app-no-drag flex items-center justify-center rounded-md transition-colors hover:bg-hover",
        if active { "bg-active" } else { "" },
        if disabled {
            "cursor-not-allowed opacity-40 hover:bg-transparent"
        } else {
            ""
        },
    ]);
    let click = move |event: MouseEvent| {
        if let Some(handler) = onclick {
            handler.call(event);
        }
    };
    if let Some(pressed) = pressed {
        rsx! {
            button {
                aria_label: label,
                aria_pressed: if pressed { "true" } else { "false" },
                class: class_name,
                "data-active": active.to_string(),
                disabled,
                r#type: "button",
                onclick: click,
                {children}
            }
        }
    } else {
        rsx! {
            button {
                aria_label: label,
                class: class_name,
                "data-active": active.to_string(),
                disabled,
                r#type: "button",
                onclick: click,
                {children}
            }
        }
    }
}

/// Static empty-state content without entrance motion.
///
/// Motion is deliberately a host concern: Dioxus plugins must apply the
/// repository's short fade/rise using their runtime reduced-motion contract.
#[component]
pub fn EmptyStateContent(
    hint: String,
    description: Option<String>,
    compact: Option<bool>,
    class: Option<String>,
    icon: Option<Element>,
    action: Option<Element>,
) -> Element {
    let compact = compact.unwrap_or(false);
    let class_name = joined_class([
        "flex flex-col items-center justify-center text-center",
        if compact {
            "gap-1 px-5 py-10"
        } else {
            "h-full gap-3 px-6"
        },
        class.as_deref().unwrap_or(""),
    ]);
    rsx! {
        div { class: class_name,
            if let Some(icon) = icon {
                span {
                    class: if compact {
                        "flex items-center justify-center text-fg-faint mb-1"
                    } else {
                        "flex items-center justify-center text-fg-faint size-10 rounded-lg bg-chip-faint"
                    },
                    {icon}
                }
            }
            span {
                class: if compact { "text-fg-subtle text-sm" } else { "text-fg-subtle text-xs" },
                "{hint}"
            }
            if let Some(description) = description {
                span {
                    class: if compact {
                        "text-fg-muted text-xs mx-auto mt-1 max-w-[300px]"
                    } else {
                        "text-fg-muted text-xs"
                    },
                    "{description}"
                }
            }
            if let Some(action) = action {
                {action}
            }
        }
    }
}
