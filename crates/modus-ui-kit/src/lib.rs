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

const SEND_STOP_LAYER: &str = "col-start-1 row-start-1 transition-[opacity,transform] duration-(--motion-duration-slow) ease-standard motion-reduce:transition-reduced-fade motion-reduce:scale-100";

/// Streaming caret glyph. Host plugins control activation; idle renders an empty fragment.
#[component]
pub fn StreamingCaret(active: bool, class: Option<String>) -> Element {
    if !active {
        return rsx! {};
    }
    let class_name = joined_class(["streaming-caret", class.as_deref().unwrap_or("")]);
    rsx! {
        span { aria_hidden: "true", class: class_name, "▏" }
    }
}

/// Composer send/stop icon with the two glyphs sharing one grid slot.
///
/// The SVG paths mirror the Tabler arrow-up and filled stop glyphs used by the
/// React implementation; cross-fade/scale classes and reduced-motion behavior
/// stay identical. Host plugins only supply sizing through `class`.
#[component]
pub fn SendStopIcon(busy: bool, class: Option<String>) -> Element {
    let class_name = joined_class([
        "inline-grid place-items-center",
        class.as_deref().unwrap_or(""),
    ]);
    let send_classes = joined_class([
        SEND_STOP_LAYER,
        if busy {
            "scale-50 opacity-0"
        } else {
            "scale-100 opacity-100"
        },
    ]);
    let stop_classes = joined_class([
        SEND_STOP_LAYER,
        "p-[12%]",
        if busy {
            "scale-100 opacity-100"
        } else {
            "scale-50 opacity-0"
        },
    ]);
    rsx! {
        span { aria_hidden: "true", class: class_name,
            svg {
                "aria-hidden": "true",
                class: send_classes,
                "data-icon": "send",
                "data-visible": if busy { "false" } else { "true" },
                fill: "none",
                height: "100%",
                stroke: "currentColor",
                stroke_linecap: "round",
                stroke_linejoin: "round",
                stroke_width: "2.2",
                view_box: "0 0 24 24",
                width: "100%",
                xmlns: "http://www.w3.org/2000/svg",
                path { d: "M12 5v14" }
                path { d: "m18 11-6-6" }
                path { d: "m6 11 6-6" }
            }
            svg {
                "aria-hidden": "true",
                class: stop_classes,
                "data-icon": "stop",
                "data-visible": if busy { "true" } else { "false" },
                fill: "currentColor",
                height: "100%",
                view_box: "0 0 24 24",
                width: "100%",
                xmlns: "http://www.w3.org/2000/svg",
                path { d: "M7 7h10v10H7z" }
            }
        }
    }
}

/// Centered Modus loading mark used by shell fallbacks.
#[component]
pub fn ModusLoadingMark() -> Element {
    rsx! {
        div { aria_label: "Loading Modus", class: "modus-loading-mark", role: "img" }
    }
}

/// Full-surface centered loading fallback.
#[component]
pub fn ModusLoadingFallback() -> Element {
    rsx! {
        div { class: "modus-loading-fallback flex h-full min-h-0 min-w-0 flex-1 items-center justify-center",
            ModusLoadingMark {}
        }
    }
}

/// Visual copy-button primitive. Clipboard writes and the copied timer are host/plugin concerns.
#[component]
pub fn CopyButton(
    label: Option<String>,
    class: Option<String>,
    copied: bool,
    onclick: Option<EventHandler<MouseEvent>>,
) -> Element {
    let class_name = joined_class([
        "copy-button relative flex size-6 items-center justify-center rounded-md text-fg-faint hover:bg-hover hover:text-fg-muted",
        class.as_deref().unwrap_or(""),
    ]);
    let click = move |event: MouseEvent| {
        if let Some(handler) = onclick {
            handler.call(event);
        }
    };
    rsx! {
        button {
            aria_label: label.unwrap_or_else(|| "Copy".to_string()),
            class: class_name,
            "data-copied": if copied { "true" },
            r#type: "button",
            onclick: click,
            svg {
                "aria-hidden": "true",
                class: "copy-button-icon copy-button-idle",
                fill: "none",
                height: "13",
                stroke: "currentColor",
                stroke_linecap: "round",
                stroke_linejoin: "round",
                stroke_width: "1.8",
                view_box: "0 0 24 24",
                width: "13",
                xmlns: "http://www.w3.org/2000/svg",
                path { d: "M7 7m0 2.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z" }
                path { d: "M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1" }
            }
            svg {
                "aria-hidden": "true",
                class: "copy-button-icon copy-button-done",
                fill: "none",
                height: "13",
                stroke: "currentColor",
                stroke_linecap: "round",
                stroke_linejoin: "round",
                stroke_width: "1.9",
                view_box: "0 0 24 24",
                width: "13",
                xmlns: "http://www.w3.org/2000/svg",
                path { d: "m5 12 5 5 10-10" }
            }
        }
    }
}

/// Read-only task checkbox glyph. Interactive state transitions are supplied by the host.
#[component]
pub fn TaskCheck(
    checked: bool,
    aria_label: String,
    class: Option<String>,
    size: Option<u32>,
    pop: Option<bool>,
    reduced_motion: Option<bool>,
) -> Element {
    let size = size.unwrap_or(16);
    let pop = pop.unwrap_or(false);
    let reduced_motion = reduced_motion.unwrap_or(false);
    let class_name = joined_class(["task-check", class.as_deref().unwrap_or("")]);
    let style = format!("width:{size}px;height:{size}px");
    let svg_size = size.to_string();
    rsx! {
        span {
            aria_label,
            class: class_name,
            "data-pop": if pop { "" },
            "data-reduced-motion": if reduced_motion { "" },
            "data-state": if checked { "checked" } else { "unchecked" },
            role: "img",
            style,
            svg {
                "aria-hidden": "true",
                fill: "none",
                height: svg_size.clone(),
                view_box: "0 0 16 16",
                width: svg_size,
                xmlns: "http://www.w3.org/2000/svg",
                rect { class: "task-check__box", height: "13.5", rx: "3.5", width: "13.5", x: "1.25", y: "1.25" }
                if checked {
                    path { class: "task-check__mark", d: "M4.6 8.3 7 10.6l4.4-5", path_length: "1" }
                }
            }
        }
    }
}
