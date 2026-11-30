use dioxus::prelude::*;

use crate::joined_class;

/// Base UI resting style for an open `Collapsible.Panel`.
pub const COLLAPSIBLE_PANEL_STYLE: &str =
    "--collapsible-panel-height: auto; --collapsible-panel-width: auto; animation-name: none;";
pub const TRACE_CLASS: &str = "flex w-full min-w-0 flex-col gap-2 *:has-[>[data-slot=trace-line]]:flex *:has-[>[data-slot=trace-line]]:w-fit *:has-[>[data-slot=trace-line]]:max-w-full *:has-[>[data-slot=trace-line]]:min-w-0 *:has-[>[data-slot=trace-line]]:rounded-lg *:has-[>[data-slot=trace-line]]:text-left *:has-[>[data-slot=trace-line]]:outline-none *:has-[>[data-slot=trace-line]]:focus-visible:ring-3 *:has-[>[data-slot=trace-line]]:focus-visible:ring-ring/30";
pub const TRACE_LINE_CLASS: &str = "flex w-fit max-w-full min-w-0 items-center gap-2 text-sm text-muted-foreground transition-colors in-[a,button]:cursor-pointer in-[a:hover,button:hover]:text-foreground data-[status=error]:text-destructive data-[status=error]:in-[a:hover,button:hover]:text-destructive data-[status=pending]:opacity-60";
pub const TRACE_ICON_CLASS: &str = "flex size-4 shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [[data-slot=trace-title]~&]:-ml-1";
pub const TRACE_CHEVRON_CLASS: &str = "transition-[transform,opacity] duration-(--motion-duration-base) group-aria-expanded/trace-collapsible-trigger:rotate-90 group-aria-expanded/trace-collapsible-trigger:opacity-70 motion-reduce:transition-reduced-fade";
pub const TRACE_COLLAPSIBLE_TRIGGER_CLASS: &str = "group/trace-collapsible-trigger flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-lg text-left text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30 has-[[data-status=error]]:text-destructive";
pub const TRACE_COLLAPSIBLE_CONTENT_CLASS: &str = "h-(--collapsible-panel-height) min-w-0 overflow-hidden transition-[height,opacity] duration-(--motion-duration-base) motion-reduce:transition-reduced-fade data-ending-style:h-0 data-starting-style:h-0 data-ending-style:opacity-0 data-starting-style:opacity-0";
pub const TRACE_COLLAPSIBLE_CONTENT_INNER_CLASS: &str = "mt-2 mb-1 ml-[calc(--spacing(2)-1px)] min-w-0 border-l pr-1 pl-4 leading-relaxed wrap-break-word text-muted-foreground";

fn optional_class(class: Option<String>) -> Option<String> {
    class.filter(|class| !class.trim().is_empty())
}

/// Settled, controlled frame of `collapsible.tsx`'s `Collapsible` root.
///
/// Base UI owns toggling, ids, keyboard handling, and the panel height
/// animation; this frame renders the resting `data-open`/`data-closed` DOM for
/// a host-supplied `open` state.
#[component]
pub fn Collapsible(
    open: bool,
    children: Element,
    class: Option<String>,
    slot: Option<String>,
) -> Element {
    rsx! {
        div {
            "data-open": open.then_some(""),
            "data-closed": (!open).then_some(""),
            "data-slot": slot.unwrap_or_else(|| "collapsible".to_string()),
            class: optional_class(class),
            {children}
        }
    }
}

/// Settled `CollapsibleTrigger`; `aria-controls` only points at a mounted panel.
#[component]
pub fn CollapsibleTrigger(
    open: bool,
    panel_id: String,
    children: Element,
    class: Option<String>,
    slot: Option<String>,
) -> Element {
    rsx! {
        button {
            r#type: "button",
            "data-panel-open": open.then_some(""),
            tabindex: "0",
            "aria-disabled": "false",
            "aria-controls": open.then_some(panel_id),
            "aria-expanded": if open { "true" } else { "false" },
            "data-slot": slot.unwrap_or_else(|| "collapsible-trigger".to_string()),
            class: optional_class(class),
            {children}
        }
    }
}

/// Settled `CollapsibleContent`; closed panels are unmounted like Base UI's default.
#[component]
pub fn CollapsibleContent(
    open: bool,
    panel_id: String,
    children: Element,
    class: Option<String>,
    slot: Option<String>,
) -> Element {
    if !open {
        return rsx! {};
    }
    rsx! {
        div {
            "data-open": "",
            id: panel_id,
            style: COLLAPSIBLE_PANEL_STYLE,
            "data-slot": slot.unwrap_or_else(|| "collapsible-content".to_string()),
            class: optional_class(class),
            {children}
        }
    }
}

/// Settled frame of `CollapsibleMotion`: mounted only while open.
///
/// Height/opacity playback and the preset/reduced-motion transitions
/// (`modus_ui_contracts::collapsible_motion_transitions`) stay with the host
/// motion runtime.
#[component]
pub fn CollapsibleMotionFrame(
    open: bool,
    children: Element,
    class: Option<String>,
    id: Option<String>,
) -> Element {
    if !open {
        return rsx! {};
    }
    rsx! {
        div {
            class: joined_class(["relative overflow-hidden", class.as_deref().unwrap_or("")]),
            "data-collapsible-motion": "true",
            id,
            style: "transform-origin: top; height: auto; opacity: 1;",
            div { style: "opacity: 1; transform: none;", {children} }
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TraceStatus {
    Running,
    Error,
    Pending,
}

impl TraceStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Error => "error",
            Self::Pending => "pending",
        }
    }
}

#[component]
pub fn Trace(children: Element, class: Option<String>) -> Element {
    rsx! {
        div {
            "data-slot": "trace",
            class: joined_class([TRACE_CLASS, class.as_deref().unwrap_or("")]),
            {children}
        }
    }
}

#[component]
pub fn TraceLine(children: Element, status: Option<TraceStatus>, class: Option<String>) -> Element {
    rsx! {
        span {
            "data-slot": "trace-line",
            "data-status": status.map(TraceStatus::as_str),
            class: joined_class([TRACE_LINE_CLASS, class.as_deref().unwrap_or("")]),
            {children}
        }
    }
}

#[component]
pub fn TraceIcon(children: Element, class: Option<String>) -> Element {
    rsx! {
        span {
            "data-slot": "trace-icon",
            "aria-hidden": "true",
            class: joined_class([TRACE_ICON_CLASS, class.as_deref().unwrap_or("")]),
            {children}
        }
    }
}

#[component]
pub fn TraceTitle(children: Element, class: Option<String>) -> Element {
    rsx! {
        span {
            "data-slot": "trace-title",
            class: joined_class(["min-w-0 truncate", class.as_deref().unwrap_or("")]),
            {children}
        }
    }
}

#[component]
pub fn TraceDescription(children: Element, class: Option<String>) -> Element {
    rsx! {
        span {
            "data-slot": "trace-description",
            class: joined_class([
                "shrink-0 text-muted-foreground/70 tabular-nums",
                class.as_deref().unwrap_or(""),
            ]),
            {children}
        }
    }
}

#[component]
pub fn TraceCollapsible(open: bool, children: Element, class: Option<String>) -> Element {
    rsx! {
        Collapsible {
            open,
            slot: "trace-collapsible",
            class: joined_class(["flex w-full min-w-0 flex-col", class.as_deref().unwrap_or("")]),
            {children}
        }
    }
}

/// Trace disclosure trigger with the rotating chevron (`IconChevronRight`).
#[component]
pub fn TraceCollapsibleTrigger(
    open: bool,
    panel_id: String,
    children: Element,
    class: Option<String>,
) -> Element {
    rsx! {
        CollapsibleTrigger {
            open,
            panel_id,
            slot: "trace-collapsible-trigger",
            class: joined_class([TRACE_COLLAPSIBLE_TRIGGER_CLASS, class.as_deref().unwrap_or("")]),
            {children}
            TraceIcon { class: TRACE_CHEVRON_CLASS,
                crate::icons::TablerIcon { name: crate::icons::TablerGlyph::ChevronRight, size: 24, stroke: "2" }
            }
        }
    }
}

/// Trace disclosure body; `class` styles the inner indented rail like React.
#[component]
pub fn TraceCollapsibleContent(
    open: bool,
    panel_id: String,
    children: Element,
    class: Option<String>,
) -> Element {
    rsx! {
        CollapsibleContent {
            open,
            panel_id,
            slot: "trace-collapsible-content",
            class: TRACE_COLLAPSIBLE_CONTENT_CLASS,
            div {
                "data-slot": "trace-collapsible-content-inner",
                class: joined_class([
                    TRACE_COLLAPSIBLE_CONTENT_INNER_CLASS,
                    class.as_deref().unwrap_or(""),
                ]),
                {children}
            }
        }
    }
}
