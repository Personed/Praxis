use dioxus::prelude::*;
use modus_ui_contracts::NavRailInput;
use modus_ui_kit::{
    AppRail, AppShell, AppSidebar, ContextSidebar, GlassMode, MainSurface, ModusBot, NavRail,
    NavRailItem, PrimaryDestination, TopBar,
};

fn shell_layers(html: &str) -> Vec<&str> {
    html.split("data-shell-layer=\"")
        .skip(1)
        .map(|rest| &rest[..rest.find('"').unwrap()])
        .collect()
}

fn count(html: &str, needle: &str) -> usize {
    html.matches(needle).count()
}

#[component]
fn ShellFrame() -> Element {
    rsx! {
        AppShell {
            rail: rsx! { AppRail { active: PrimaryDestination::DirectMessages } },
            sidebar: rsx! { ContextSidebar { "Group list" } },
            main: rsx! {
                MainSurface {
                    TopBar { "Room title" }
                    div { "Room content" }
                }
            },
            activity: rsx! { aside { "data-shell-layer": "activity-inspector", "Activity" } },
        }
    }
}

#[test]
fn app_shell_keeps_rail_sidebar_main_and_activity_in_order() {
    let html = dioxus_ssr::render_element(rsx! { ShellFrame {} });
    assert_eq!(
        shell_layers(&html),
        [
            "app-shell",
            "app-rail",
            "context-sidebar",
            "main-surface",
            "top-bar",
            "activity-inspector"
        ]
    );
    assert!(html.contains("class=\"app-shell flex h-screen min-h-0 flex-col\""));
    assert!(html.contains("data-glass-mode=\"solid\""));
    assert!(html.contains("data-testid=\"app-shell\""));
    assert!(html.contains("<main data-shell-layer=\"main-surface\">"));
    assert!(html.contains("<header data-shell-layer=\"top-bar\">Room title</header>"));
    assert!(html.contains("class=\"contents\""));
    assert!(html.contains("Room content"));
}

#[test]
fn app_shell_exposes_native_glass_without_elevating_main() {
    let html = dioxus_ssr::render_element(rsx! {
        AppShell {
            class: "app-root".to_string(),
            glass_mode: GlassMode::Native,
            MainSurface { class: "surface-main".to_string(), id: "main", "Chat" }
        }
    });
    assert!(html.contains("class=\"app-shell flex h-screen min-h-0 flex-col app-root\""));
    assert!(html.contains("data-glass-mode=\"native\""));
    assert!(html.contains("class=\"surface-main\""));
    assert!(html.contains("id=\"main\""));
    assert!(!html.contains("surface-glass"));
}

#[component]
fn Rail(active: PrimaryDestination, clearance: bool) -> Element {
    rsx! {
        AppRail { active, top_chrome_clearance: clearance, on_navigate: move |_| {} }
    }
}

#[test]
fn app_rail_labels_destinations_and_marks_the_active_one() {
    let html = dioxus_ssr::render_element(rsx! {
        Rail { active: PrimaryDestination::DirectMessages, clearance: false }
    });
    assert!(html.contains("aria-label=\"Primary navigation\""));
    assert!(html.contains("class=\"app-rail\""));
    assert!(!html.contains("data-top-chrome-clearance"));
    assert!(html.contains(
        "aria-label=\"Projects\" aria-current=\"page\" class=\"app-rail-item app-rail-item-selected\" title=\"Projects\""
    ));
    assert!(html.contains("aria-label=\"Settings\" class=\"app-rail-item\" title=\"Settings\""));
    assert!(
        html.contains("class=\"app-rail-mark\" data-testid=\"app-rail-brand\" title=\"Modus\"")
    );
    assert!(html.contains("aria-label=\"Modus\" class=\"overflow-visible size-7\" role=\"img\""));
    assert_eq!(count(&html, "width=\"20\""), 2);
    assert_eq!(count(&html, "stroke-width=\"1.65\""), 2);
    assert!(html.contains("tabler-icon tabler-icon-message-circle"));
    assert!(html.contains("tabler-icon tabler-icon-settings"));
    assert!(!html.contains(">Projects<"));
    assert!(!html.contains(">Settings<"));
}

#[test]
fn app_rail_keeps_slots_and_reserves_top_chrome_clearance() {
    let html = dioxus_ssr::render_element(rsx! {
        Rail { active: PrimaryDestination::Settings, clearance: true }
    });
    assert!(html.contains("class=\"app-rail app-rail-top-chrome-clearance\""));
    assert!(html.contains("data-top-chrome-clearance=\"true\""));
    assert!(html.contains(
        "aria-label=\"Settings\" aria-current=\"page\" class=\"app-rail-item app-rail-item-selected\""
    ));
    assert!(html.contains("aria-label=\"Projects\" class=\"app-rail-item\""));
    assert_eq!(count(&html, "class=\"app-rail-item"), 2);
}

#[test]
fn modus_bot_renders_the_static_rest_pose() {
    let html = dioxus_ssr::render_element(rsx! { ModusBot {} });
    assert!(html.contains("shape-rendering=\"crispEdges\""));
    assert!(html.contains("style=\"color: #863ff5;\""));
    assert!(html.contains("viewBox=\"0 0 64 64\""));
    for id in [
        "mb-root", "mb-eyes", "mb-body", "mb-legs", "mb-leg-1", "mb-leg-2", "mb-leg-3",
    ] {
        assert!(html.contains(&format!("id=\"{id}\"")), "{id}");
    }
    assert_eq!(count(&html, "<rect"), 9);
}

#[component]
fn Sidebar(
    active: PrimaryDestination,
    pinned: bool,
    rail: NavRailInput,
    show_new_profile: bool,
    with_list: bool,
    traffic_light_clearance: bool,
    can_create_session: bool,
) -> Element {
    rsx! {
        AppSidebar {
            active,
            pinned,
            can_create_session,
            rail,
            show_new_profile,
            traffic_light_clearance,
            before_projects: rsx! { div { "Pinned chats" } },
            context_list: if with_list { Some(rsx! { div { "Chat list" } }) } else { None },
            on_navigate: move |_| {},
            on_pinned_change: move |_| {},
            on_new_message: move |_| {},
            on_new_profile: move |_| {},
        }
    }
}

fn sidebar(active: PrimaryDestination, pinned: bool, rail: NavRailInput) -> String {
    dioxus_ssr::render_element(rsx! {
        Sidebar {
            active,
            pinned,
            rail,
            show_new_profile: true,
            with_list: true,
            traffic_light_clearance: false,
            can_create_session: true,
        }
    })
}

#[test]
fn pinned_sidebar_reserves_the_expanded_width_with_list_and_labels() {
    let html = sidebar(
        PrimaryDestination::DirectMessages,
        true,
        NavRailInput::default(),
    );
    assert!(html.contains("class=\"app-sidebar-slot relative h-full shrink-0\""));
    assert!(html.contains("data-destination=\"direct-messages\""));
    assert!(html.contains("data-testid=\"app-sidebar\""));
    assert!(html.contains("style=\"width: 284px;\""));
    assert!(html.contains(
        "class=\"nav-rail app-context-sidebar flex h-full flex-col app-sidebar-rail justify-between gap-3 px-2 pb-2 pt-3\""
    ));
    assert!(html.contains("data-expanded=\"true\" data-overlay=\"false\" data-pinned=\"true\""));
    assert!(html.contains("aria-label=\"Unpin sidebar\" aria-pressed=\"true\""));
    assert!(html.contains("tabler-icon-pinned-off"));
    assert!(html.contains(">Modus</span>"));
    assert!(html.contains("Pinned chats"));
    assert!(html.contains("data-shell-layer=\"context-sidebar\""));
    assert!(html.contains("Chat list"));
    assert!(html.contains("aria-label=\"New Agent\""));
    let automations = html.find("aria-label=\"Automations\"").unwrap();
    let settings = html.find("aria-label=\"Settings\"").unwrap();
    assert!(automations < settings);
    assert!(!html.contains("title=\"Settings\""));
    assert!(!html.contains("aria-label=\"Projects\""));
}

#[test]
fn unpinned_idle_sidebar_is_a_floating_icon_rail() {
    let html = sidebar(PrimaryDestination::Settings, false, NavRailInput::default());
    assert!(html.contains("style=\"width: 92px;\""));
    assert!(html.contains("absolute inset-y-0 left-0 z-40"));
    assert!(html.contains("data-expanded=\"false\""));
    assert!(!html.contains(">Modus</span>"));
    assert!(!html.contains("sidebar-pin-button"));
    assert!(!html.contains("Pinned chats"));
    assert!(!html.contains("Chat list"));
    assert!(html.contains("<div class=\"flex-1\"></div>"));
    assert!(!html.contains("aria-label=\"New Agent\""));
    assert!(html.contains(
        "aria-current=\"page\" aria-label=\"Settings\" class=\"nav-rail-item\" data-current=\"true\""
    ));
    assert!(html.contains("title=\"Settings\""));
    assert!(html.contains("style=\"opacity: 0; transform: translateX(-4px);\""));
}

#[test]
fn hovered_unpinned_sidebar_overlays_without_reflowing_main() {
    let rail = NavRailInput {
        pointer_inside: true,
        ..NavRailInput::default()
    };
    let html = sidebar(PrimaryDestination::DirectMessages, false, rail);
    assert!(html.contains("style=\"width: 92px;\""));
    assert!(html.contains("style=\"width: 260px;\""));
    assert!(html.contains("data-expanded=\"true\" data-overlay=\"true\""));
    assert!(html.contains("aria-label=\"Pin sidebar open\" aria-pressed=\"false\""));
    assert!(html.contains("tabler-icon-pin\""));
    assert!(html.contains("Chat list"));
}

#[test]
fn compact_sidebar_renders_the_menu_button_and_sheet() {
    let closed = sidebar(
        PrimaryDestination::DirectMessages,
        false,
        NavRailInput {
            compact: true,
            ..NavRailInput::default()
        },
    );
    assert!(closed.contains("aria-expanded=\"false\" aria-label=\"Menu\""));
    assert!(!closed.contains("<nav"));
    let open = sidebar(
        PrimaryDestination::DirectMessages,
        false,
        NavRailInput {
            compact: true,
            sheet_open: true,
            ..NavRailInput::default()
        },
    );
    assert!(open.contains("aria-expanded=\"true\" aria-label=\"Menu\""));
    assert!(open.contains("class=\"dialog-scrim absolute inset-0\" tabindex=\"-1\""));
    assert!(open.contains("class=\"relative h-full max-w-[85vw]\""));
    assert!(open.contains("data-compact=\"true\" data-expanded=\"true\" data-overlay=\"true\""));
    assert!(!open.contains("absolute inset-y-0 left-0 z-40"));
    assert!(!open.contains("sidebar-pin-button"));
    assert!(open.contains(">Modus</span>"));
}

#[test]
fn sidebar_disables_new_message_and_hides_new_profile_outside_direct_messages() {
    let html = dioxus_ssr::render_element(rsx! {
        Sidebar {
            active: PrimaryDestination::Automations,
            pinned: true,
            rail: NavRailInput::default(),
            show_new_profile: true,
            with_list: false,
            traffic_light_clearance: true,
            can_create_session: false,
        }
    });
    assert!(html.contains(
        "aria-label=\"New message\" class=\"nav-rail-item\" data-current=\"false\" disabled"
    ));
    assert!(!html.contains("aria-label=\"New Agent\""));
    assert!(html.contains("pt-10"));
    assert!(html.contains("data-destination=\"automations\""));
    assert!(html.contains("<div class=\"flex-1\"></div>"));
    assert!(!html.contains("data-shell-layer=\"context-sidebar\""));
}

#[component]
fn LocalizedSidebar() -> Element {
    rsx! {
        AppSidebar {
            active: PrimaryDestination::DirectMessages,
            pinned: true,
            can_create_session: true,
            locale: "pt-BR".to_string(),
            reduced_motion: true,
        }
    }
}

#[test]
fn sidebar_localizes_labels_and_reports_reduced_motion() {
    let html = dioxus_ssr::render_element(rsx! { LocalizedSidebar {} });
    assert!(html.contains("aria-label=\"Nova mensagem\""));
    assert!(html.contains("aria-label=\"Configurações\""));
    assert!(html.contains("aria-label=\"Desafixar sidebar\""));
    assert!(html.contains("data-reduced-motion=\"true\""));
}

#[component]
fn StandaloneRail() -> Element {
    rsx! {
        NavRail {
            label: "Primary navigation".to_string(),
            compact_menu_label: "Menu".to_string(),
            state: NavRailInput { held: true, ..NavRailInput::default() },
            reduced_motion: true,
            NavRailItem { icon: rsx! { span {} }, label: "New message".to_string(), on_select: move |_| {} }
            NavRailItem {
                icon: rsx! { span {} },
                label: "Settings".to_string(),
                current: true,
                expanded: false,
                reduced_motion: true,
            }
        }
    }
}

#[test]
fn nav_rail_items_follow_expansion_and_reduced_motion() {
    let html = dioxus_ssr::render_element(rsx! { StandaloneRail {} });
    assert!(html.contains("data-expanded=\"true\" data-overlay=\"true\" data-pinned=\"false\""));
    assert!(html.contains("style=\"opacity: 1; transform: none;\">New message</span>"));
    assert!(html.contains("style=\"opacity: 0; transform: none;\">Settings</span>"));
    assert!(html.contains("title=\"Settings\""));
    assert!(!html.contains("title=\"New message\""));
}

#[test]
fn primary_destination_parsing_falls_back_to_direct_messages() {
    assert_eq!(
        PrimaryDestination::parse("settings"),
        PrimaryDestination::Settings
    );
    assert_eq!(
        PrimaryDestination::parse("automations"),
        PrimaryDestination::Automations
    );
    assert_eq!(
        PrimaryDestination::parse("groups"),
        PrimaryDestination::DirectMessages
    );
    assert_eq!(PrimaryDestination::Settings.as_str(), "settings");
}
