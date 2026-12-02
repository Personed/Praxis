//! Controlled Dioxus counterparts of `components/shell/*` and the
//! `components/ui/NavRail.tsx` layout they compose.
//!
//! Every component renders the settled frame for host-supplied state. Hover,
//! keyboard-focus and hold tracking, the compact `matchMedia` query, sheet focus
//! management, Escape handling, `localStorage`, window dragging/chrome, routing,
//! and Motion playback stay in the host runtime; feed their results through
//! [`NavRailInput`] and the explicit props.

use dioxus::prelude::*;
use modus_ui_contracts::{
    NavRailInput, NavRailLayout, app_sidebar_reserved_width, nav_rail_layout, nav_rail_motion,
    normalize_primary_destination, shell_text,
};

use crate::joined_class;

const ICON_RAIL: u32 = 20;
const ICON_RAIL_STROKE: &str = "1.65";
const ICON_SM: u32 = 14;
const ICON_SM_STROKE: &str = "1.8";
const MODUS_BOT_PURPLE: &str = "#863ff5";

const ICON_MESSAGE_CIRCLE: &[&str] = &[
    "M3 20l1.3 -3.9c-2.324 -3.437 -1.426 -7.872 2.1 -10.374c3.526 -2.501 8.59 -2.296 11.845 .48c3.255 2.777 3.695 7.266 1.029 10.501c-2.666 3.235 -7.615 4.215 -11.574 2.293l-4.7 1",
];
const ICON_SETTINGS: &[&str] = &[
    "M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065",
    "M9 12a3 3 0 1 0 6 0a3 3 0 0 0 -6 0",
];
const ICON_EDIT: &[&str] = &[
    "M7 7h-1a2 2 0 0 0 -2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2 -2v-1",
    "M20.385 6.585a2.1 2.1 0 0 0 -2.97 -2.97l-8.415 8.385v3h3l8.385 -8.415",
    "M16 5l3 3",
];
const ICON_USER_PLUS: &[&str] = &[
    "M8 7a4 4 0 1 0 8 0a4 4 0 0 0 -8 0",
    "M16 19h6",
    "M19 16v6",
    "M6 21v-2a4 4 0 0 1 4 -4h4",
];
const ICON_CLOCK: &[&str] = &["M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0", "M12 7v5l3 3"];
const ICON_LAYOUT_SIDEBAR_LEFT_EXPAND: &[&str] = &[
    "M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2l0 -12",
    "M9 4v16",
    "M14 10l2 2l-2 2",
];
const ICON_LAYOUT_SIDEBAR_LEFT_COLLAPSE: &[&str] = &[
    "M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2l0 -12",
    "M9 4v16",
    "M16 10l-2 2l2 2",
];
const ICON_MENU_2: &[&str] = &["M4 6l16 0", "M4 12l16 0", "M4 18l16 0"];

/// Outline Tabler glyph with `@tabler/icons-react` attributes and class names.
fn tabler_icon(
    name: &'static str,
    paths: &'static [&'static str],
    size: u32,
    stroke: &'static str,
    aria_hidden: bool,
) -> Element {
    let class_name = format!("tabler-icon tabler-icon-{name}");
    let size = size.to_string();
    rsx! {
        svg {
            "aria-hidden": if aria_hidden { Some("true") } else { None },
            class: class_name,
            fill: "none",
            height: size.clone(),
            stroke: "currentColor",
            stroke_linecap: "round",
            stroke_linejoin: "round",
            stroke_width: stroke,
            view_box: "0 0 24 24",
            width: size,
            xmlns: "http://www.w3.org/2000/svg",
            for d in paths.iter() {
                path { d: *d }
            }
        }
    }
}

/// Primary destination (`navigation-state.ts` `PrimaryDestination`).
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum PrimaryDestination {
    #[default]
    DirectMessages,
    Automations,
    Settings,
}

impl PrimaryDestination {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::DirectMessages => "direct-messages",
            Self::Automations => "automations",
            Self::Settings => "settings",
        }
    }

    /// Unknown persisted values fall back to direct messages, like `normalizePrimaryDestination`.
    pub fn parse(value: &str) -> Self {
        match normalize_primary_destination(&serde_json::Value::from(value)).as_str() {
            "settings" => Self::Settings,
            "automations" => Self::Automations,
            _ => Self::DirectMessages,
        }
    }
}

/// `AppShell` glass metadata (`data-glass-mode`).
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum GlassMode {
    Native,
    #[default]
    Solid,
}

impl GlassMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Native => "native",
            Self::Solid => "solid",
        }
    }
}

/// Root desktop frame (`AppShell`): rail, sidebar, main, activity, then children.
#[component]
pub fn AppShell(
    children: Element,
    class: Option<String>,
    glass_mode: Option<GlassMode>,
    rail: Option<Element>,
    sidebar: Option<Element>,
    main: Option<Element>,
    activity: Option<Element>,
) -> Element {
    let class_name = joined_class([
        "app-shell flex h-screen min-h-0 flex-col",
        class.as_deref().unwrap_or(""),
    ]);
    rsx! {
        div {
            class: class_name,
            "data-glass-mode": glass_mode.unwrap_or_default().as_str(),
            "data-shell-layer": "app-shell",
            "data-testid": "app-shell",
            {rail}
            {sidebar}
            {main}
            {activity}
            {children}
        }
    }
}

/// Main content landmark (`MainSurface`); extra attributes spread like React props.
#[component]
pub fn MainSurface(
    children: Element,
    class: Option<String>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    rsx! {
        main {
            class,
            "data-shell-layer": "main-surface",
            ..attributes,
            {children}
        }
    }
}

/// Room header landmark (`TopBar`); window drag regions are host attributes.
#[component]
pub fn TopBar(
    children: Element,
    class: Option<String>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    rsx! {
        header {
            class,
            "data-shell-layer": "top-bar",
            ..attributes,
            {children}
        }
    }
}

/// Layout marker for the contextual list beside the rail (`ContextSidebar`).
#[component]
pub fn ContextSidebar(children: Element, class: Option<String>) -> Element {
    rsx! {
        div {
            class: joined_class(["contents", class.as_deref().unwrap_or("")]),
            "data-shell-layer": "context-sidebar",
            "data-testid": "context-sidebar",
            {children}
        }
    }
}

/// Static rest pose of the `ModusBot` mascot; the personality loop is host motion.
#[component]
pub fn ModusBot(class: Option<String>, color: Option<String>) -> Element {
    let color = color.unwrap_or_else(|| MODUS_BOT_PURPLE.to_string());
    rsx! {
        svg {
            "aria-label": "Modus",
            class: joined_class(["overflow-visible", class.as_deref().unwrap_or("")]),
            role: "img",
            shape_rendering: "crispEdges",
            style: "color: {color};",
            view_box: "0 0 64 64",
            xmlns: "http://www.w3.org/2000/svg",
            g {
                id: "mb-root",
                fill: "currentColor",
                style: "transform-box: fill-box; transform-origin: 50% 100%;",
                g { id: "mb-eyes", style: "transform-box: fill-box; transform-origin: 50% 50%;",
                    rect { x: "18", y: "11", width: "8", height: "19" }
                    rect { x: "37", y: "11", width: "11", height: "19" }
                }
                g { id: "mb-body", style: "transform-box: fill-box; transform-origin: 50% 100%;",
                    rect { x: "7", y: "30", width: "52", height: "11" }
                }
                g { id: "mb-legs",
                    g { id: "mb-leg-1", style: "transform-box: fill-box; transform-origin: 50% 0%;",
                        rect { x: "7", y: "41", width: "11", height: "10" }
                        rect { x: "7", y: "51", width: "10", height: "1" }
                    }
                    g { id: "mb-leg-2", style: "transform-box: fill-box; transform-origin: 50% 0%;",
                        rect { x: "26", y: "41", width: "11", height: "10" }
                        rect { x: "27", y: "51", width: "9", height: "1" }
                    }
                    g { id: "mb-leg-3", style: "transform-box: fill-box; transform-origin: 50% 0%;",
                        rect { x: "48", y: "41", width: "11", height: "10" }
                        rect { x: "48", y: "51", width: "10", height: "1" }
                    }
                }
            }
        }
    }
}

fn forward<T: 'static>(handler: Option<EventHandler<T>>, value: T) {
    if let Some(handler) = handler {
        handler.call(value);
    }
}

/// Legacy 68px primary icon rail (`AppRail`).
///
/// Labels match React: `shell.projects` resolves with the default locale and
/// Settings stays the literal English label.
#[component]
pub fn AppRail(
    active: PrimaryDestination,
    top_chrome_clearance: Option<bool>,
    on_navigate: Option<EventHandler<PrimaryDestination>>,
) -> Element {
    let clearance = top_chrome_clearance.unwrap_or(false);
    let projects = shell_text("shell.projects", None, None);
    let rail_item = |destination: PrimaryDestination| {
        joined_class([
            "app-rail-item",
            if active == destination {
                "app-rail-item-selected"
            } else {
                ""
            },
        ])
    };
    let current = |destination: PrimaryDestination| (active == destination).then_some("page");
    rsx! {
        nav {
            "aria-label": "Primary navigation",
            class: joined_class([
                "app-rail",
                if clearance { "app-rail-top-chrome-clearance" } else { "" },
            ]),
            "data-top-chrome-clearance": clearance.then_some("true"),
            "data-shell-layer": "app-rail",
            div { class: "app-rail-mark", "data-testid": "app-rail-brand", title: "Modus",
                ModusBot { class: "size-7".to_string() }
            }
            div { class: "flex flex-col gap-1",
                button {
                    "aria-label": projects.clone(),
                    "aria-current": current(PrimaryDestination::DirectMessages),
                    class: rail_item(PrimaryDestination::DirectMessages),
                    title: projects.clone(),
                    r#type: "button",
                    onclick: move |_| forward(on_navigate, PrimaryDestination::DirectMessages),
                    {tabler_icon("message-circle", ICON_MESSAGE_CIRCLE, ICON_RAIL, ICON_RAIL_STROKE, true)}
                }
            }
            div { class: "mt-auto",
                button {
                    "aria-label": "Settings",
                    "aria-current": current(PrimaryDestination::Settings),
                    class: rail_item(PrimaryDestination::Settings),
                    title: "Settings",
                    r#type: "button",
                    onclick: move |_| forward(on_navigate, PrimaryDestination::Settings),
                    {tabler_icon("settings", ICON_SETTINGS, ICON_RAIL, ICON_RAIL_STROKE, true)}
                }
            }
        }
    }
}

fn reveal_style(visible: bool, reduced_motion: bool) -> String {
    if visible {
        return "opacity: 1; transform: none;".to_string();
    }
    let offset = nav_rail_motion(reduced_motion)["offsetX"]
        .as_i64()
        .unwrap_or(0);
    if offset == 0 {
        "opacity: 0; transform: none;".to_string()
    } else {
        format!("opacity: 0; transform: translateX({offset}px);")
    }
}

/// Rail content that is visible only while expanded (`NavRailReveal`).
///
/// `appear` is the host's mount-time entrance decision (never on the rail's
/// first render); SSR emits the settled opacity/offset frame.
#[component]
pub fn NavRailReveal(
    children: Element,
    visible: bool,
    appear: Option<bool>,
    reduced_motion: Option<bool>,
    class: Option<String>,
) -> Element {
    rsx! {
        span {
            "aria-hidden": "true",
            class,
            "data-appear": appear.unwrap_or(false).then_some(""),
            style: reveal_style(visible, reduced_motion.unwrap_or(false)),
            {children}
        }
    }
}

/// One rail destination or action (`NavRailItem`): icon always, label while expanded.
///
/// `expanded` defaults to the static pinned rail used outside `NavRail`;
/// collapsing a compact sheet after selection is a host concern.
#[component]
pub fn NavRailItem(
    icon: Element,
    label: String,
    current: Option<bool>,
    disabled: Option<bool>,
    expanded: Option<bool>,
    reduced_motion: Option<bool>,
    on_select: Option<EventHandler<()>>,
) -> Element {
    let current = current.unwrap_or(false);
    let expanded = expanded.unwrap_or(true);
    rsx! {
        button {
            "aria-current": current.then_some("page"),
            "aria-label": label.clone(),
            class: "nav-rail-item",
            "data-current": if current { "true" } else { "false" },
            disabled: disabled.unwrap_or(false),
            title: (!expanded).then(|| label.clone()),
            r#type: "button",
            onclick: move |_| forward(on_select, ()),
            span { "aria-hidden": "true", class: "nav-rail-item-icon", {icon} }
            NavRailReveal {
                class: "nav-rail-item-label".to_string(),
                reduced_motion,
                visible: expanded,
                "{label}"
            }
        }
    }
}

/// Navigation rail landmark (`NavRail`) for host-tracked expansion reasons.
///
/// Compact viewports render the menu button and, while `state.sheet_open`,
/// the overlay sheet holding the same nav. Pointer/focus/hold tracking, the
/// hover-close delay, Escape collapse, and sheet focus moves are host-bound.
#[component]
pub fn NavRail(
    children: Element,
    label: String,
    compact_menu_label: String,
    state: NavRailInput,
    reduced_motion: Option<bool>,
    class: Option<String>,
    on_toggle_sheet: Option<EventHandler<()>>,
    on_close_sheet: Option<EventHandler<()>>,
) -> Element {
    let layout: NavRailLayout = nav_rail_layout(state);
    let reduced = reduced_motion.unwrap_or(false);
    let flag = |value: bool| if value { "true" } else { "false" };
    let nav = rsx! {
        nav {
            "aria-label": label,
            class: joined_class([
                "nav-rail app-context-sidebar flex h-full flex-col",
                if layout.floating { "absolute inset-y-0 left-0 z-40" } else { "" },
                class.as_deref().unwrap_or(""),
            ]),
            "data-compact": flag(state.compact),
            "data-expanded": flag(layout.expanded),
            "data-overlay": flag(layout.overlay),
            "data-pinned": flag(state.pinned),
            "data-reduced-motion": flag(reduced),
            style: "width: {layout.width}px;",
            {children}
        }
    };
    if !state.compact {
        return nav;
    }
    let menu_button_label = compact_menu_label.clone();
    rsx! {
        div { class: "nav-rail-compact flex h-full w-full flex-col items-center pt-3",
            button {
                "aria-expanded": flag(state.sheet_open),
                "aria-label": menu_button_label,
                class: "nav-rail-icon-button outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/35",
                r#type: "button",
                onclick: move |_| forward(on_toggle_sheet, ()),
                {tabler_icon("menu-2", ICON_MENU_2, ICON_RAIL, ICON_RAIL_STROKE, true)}
            }
        }
        if state.sheet_open {
            div { class: "fixed inset-0 z-50 flex",
                button {
                    "aria-label": compact_menu_label,
                    class: "dialog-scrim absolute inset-0",
                    tabindex: "-1",
                    r#type: "button",
                    onclick: move |_| forward(on_close_sheet, ()),
                }
                div { class: "relative h-full max-w-[85vw]", {nav} }
            }
        }
    }
}

/// The single left sidebar (`AppSidebar`): brand, primary actions, the
/// contextual list, Automations and Settings inside one [`NavRail`].
///
/// `rail` carries the host-tracked expansion reasons; its `pinned` field is
/// replaced by `pinned`. `show_new_profile` mirrors React's `onNewProfile`
/// presence and `context_list` its `children`. Persisting the pin choice
/// (`modus.sidebar.pinned`) and navigation are host-bound.
#[component]
pub fn AppSidebar(
    active: PrimaryDestination,
    pinned: bool,
    can_create_session: bool,
    rail: Option<NavRailInput>,
    reduced_motion: Option<bool>,
    show_new_profile: Option<bool>,
    traffic_light_clearance: Option<bool>,
    brand_appear: Option<bool>,
    locale: Option<String>,
    before_projects: Option<Element>,
    context_list: Option<Element>,
    on_navigate: Option<EventHandler<PrimaryDestination>>,
    on_pinned_change: Option<EventHandler<bool>>,
    on_new_message: Option<EventHandler<()>>,
    on_new_profile: Option<EventHandler<()>>,
    on_toggle_sheet: Option<EventHandler<()>>,
    on_close_sheet: Option<EventHandler<()>>,
) -> Element {
    let state = NavRailInput {
        pinned,
        ..rail.unwrap_or_default()
    };
    let layout = nav_rail_layout(state);
    let expanded = layout.expanded;
    let reduced = reduced_motion.unwrap_or(false);
    let locale = locale.as_deref();
    let t = |key: &str| shell_text(key, locale, None);
    let pin_label = t(if pinned {
        "shell.unpinSidebar"
    } else {
        "shell.pinSidebar"
    });
    let rail_class = joined_class([
        "app-sidebar-rail justify-between gap-3 px-2 pb-2",
        if traffic_light_clearance.unwrap_or(false) {
            "pt-10"
        } else {
            "pt-3"
        },
    ]);
    let show_new_profile =
        show_new_profile.unwrap_or(false) && active == PrimaryDestination::DirectMessages;
    let context_list = context_list.filter(|_| expanded);
    rsx! {
        div {
            class: "app-sidebar-slot relative h-full shrink-0",
            "data-destination": active.as_str(),
            "data-pinned": if pinned { "true" } else { "false" },
            "data-shell-layer": "app-sidebar",
            "data-testid": "app-sidebar",
            style: "width: {app_sidebar_reserved_width(pinned)}px;",
            NavRail {
                class: rail_class,
                compact_menu_label: t("shell.menu"),
                label: "Primary navigation".to_string(),
                state,
                reduced_motion: reduced,
                on_toggle_sheet,
                on_close_sheet,
                div { class: "flex min-h-0 flex-1 flex-col overflow-x-hidden",
                    div {
                        class: "flex h-8 shrink-0 items-center gap-2 pl-[6px]",
                        "data-testid": "app-rail-brand",
                        ModusBot { class: "size-7 shrink-0".to_string() }
                        if expanded {
                            NavRailReveal {
                                appear: brand_appear.unwrap_or(false),
                                class: "min-w-0 truncate text-sm font-semibold text-fg".to_string(),
                                reduced_motion: reduced,
                                visible: true,
                                "Praxis"
                            }
                        }
                        if !state.compact {
                            button {
                                "aria-expanded": if expanded { "true" } else { "false" },
                                "aria-label": pin_label.clone(),
                                "aria-pressed": if pinned { "true" } else { "false" },
                                class: "nav-rail-icon-button sidebar-pin-button shrink-0",
                                title: pin_label,
                                r#type: "button",
                                onclick: move |_| forward(on_pinned_change, !pinned),
                                if pinned {
                                    {tabler_icon("layout-sidebar-left-collapse", ICON_LAYOUT_SIDEBAR_LEFT_COLLAPSE, ICON_SM, ICON_SM_STROKE, true)}
                                } else {
                                    {tabler_icon("layout-sidebar-left-expand", ICON_LAYOUT_SIDEBAR_LEFT_EXPAND, ICON_SM, ICON_SM_STROKE, true)}
                                }
                            }
                        }
                    }
                    div { class: "app-sidebar-primary mt-4 flex flex-col gap-1",
                        NavRailItem {
                            disabled: !can_create_session,
                            expanded,
                            icon: tabler_icon("edit", ICON_EDIT, ICON_RAIL, ICON_RAIL_STROKE, false),
                            label: t("shell.newMessage"),
                            reduced_motion: reduced,
                            on_select: move |_| forward(on_new_message, ()),
                        }
                        if show_new_profile {
                            NavRailItem {
                                expanded,
                                icon: tabler_icon("user-plus", ICON_USER_PLUS, ICON_RAIL, ICON_RAIL_STROKE, false),
                                label: t("shell.newProfile"),
                                reduced_motion: reduced,
                                on_select: move |_| forward(on_new_profile, ()),
                            }
                        }
                    }
                    if expanded {
                        {before_projects}
                    }
                    if let Some(list) = context_list {
                        div {
                            class: "mt-1 flex min-h-0 flex-1 flex-col",
                            "data-shell-layer": "context-sidebar",
                            "data-testid": "context-sidebar",
                            {list}
                        }
                    } else {
                        div { class: "flex-1" }
                    }
                }
                div { class: "app-sidebar-footer flex flex-col gap-1 pt-2",
                    NavRailItem {
                        current: active == PrimaryDestination::Automations,
                        expanded,
                        icon: tabler_icon("clock", ICON_CLOCK, ICON_RAIL, ICON_RAIL_STROKE, false),
                        label: t("shell.automations"),
                        reduced_motion: reduced,
                        on_select: move |_| forward(on_navigate, PrimaryDestination::Automations),
                    }
                    NavRailItem {
                        current: active == PrimaryDestination::Settings,
                        expanded,
                        icon: tabler_icon("settings", ICON_SETTINGS, ICON_RAIL, ICON_RAIL_STROKE, false),
                        label: t("shell.settings"),
                        reduced_motion: reduced,
                        on_select: move |_| forward(on_navigate, PrimaryDestination::Settings),
                    }
                }
            }
        }
    }
}
