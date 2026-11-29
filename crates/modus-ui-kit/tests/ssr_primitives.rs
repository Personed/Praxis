use dioxus::prelude::*;
use modus_ui_kit::{EmptyStateContent, PanelHeader, Surface, SurfaceTone, ToolbarButton};

#[test]
fn surface_matches_react_semantics() {
    let html = dioxus_ssr::render_element(rsx! {
        Surface {
            tone: SurfaceTone::Raised,
            class: "custom-shell".to_string(),
            "content"
        }
    });

    assert!(html.contains("modus-surface"));
    assert!(html.contains("surface-raised"));
    assert!(html.contains("custom-shell"));
    assert!(html.contains("data-surface=\"raised\""));
    assert!(html.contains("content"));
}

#[test]
fn surface_defaults_to_main() {
    let html = dioxus_ssr::render_element(rsx! {
        Surface { "content" }
    });

    assert!(html.contains("surface-main"));
    assert!(html.contains("data-surface=\"main\""));
}

#[test]
fn panel_header_renders_title_and_optional_actions() {
    let html = dioxus_ssr::render_element(rsx! {
        PanelHeader {
            title: "Activity".to_string(),
            button { "action" }
        }
    });

    assert!(html.contains("flex h-9 shrink-0 items-center justify-between px-3"));
    assert!(html.contains("text-sm font-normal text-fg-subtle"));
    assert!(html.contains("Activity"));
    assert!(html.contains("action"));
}

#[test]
fn empty_state_content_preserves_compact_copy_classes() {
    let html = dioxus_ssr::render_element(rsx! {
        EmptyStateContent {
            hint: "No runs yet".to_string(),
            description: "Start a run to see activity.".to_string(),
            compact: true,
            icon: rsx! { span { "icon" } },
            action: rsx! { button { "cta" } }
        }
    });

    assert!(html.contains("gap-1 px-5 py-10"));
    assert!(html.contains("No runs yet"));
    assert!(html.contains("Start a run to see activity."));
    assert!(html.contains("max-w-[300px]"));
    assert!(html.contains("icon"));
    assert!(html.contains("cta"));
}

#[test]
fn toolbar_button_preserves_chrome_classes_and_state() {
    let html = dioxus_ssr::render_element(rsx! {
        ToolbarButton {
            label: "Open inspector".to_string(),
            active: true,
            disabled: true,
            pressed: true,
            span { "glyph" }
        }
    });

    assert!(html.contains("toolbar-icon-button"));
    assert!(html.contains("app-no-drag"));
    assert!(html.contains("bg-active"));
    assert!(html.contains("cursor-not-allowed opacity-40"));
    assert!(html.contains("aria-label=\"Open inspector\""));
    assert!(html.contains("aria-pressed=\"true\""));
    assert!(html.contains("data-active=\"true\""));
    assert!(html.contains("disabled"));
    assert!(html.contains("glyph"));
}
