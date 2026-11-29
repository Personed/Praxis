use dioxus::prelude::*;

#[test]
fn citation_preserves_static_and_link_semantics() {
    let static_html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::Citation {
            index: 3,
            source: "docs.rs".to_string(),
            class: "extra".to_string(),
        }
    });
    assert!(static_html.contains("<span"));
    assert!(static_html.contains("rr-cite rr-cite--static extra"));
    assert!(static_html.contains("rr-cite__index"));
    assert!(static_html.contains(">3</span>"));
    assert!(static_html.contains("rr-cite__source"));
    assert!(static_html.contains("docs.rs"));

    let linked = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::Citation {
            index: 2,
            source: "fallback".to_string(),
            title: "Rust reference".to_string(),
            href: "https://example.test/ref".to_string(),
        }
    });
    assert!(linked.contains("<a"));
    assert!(linked.contains("href=\"https://example.test/ref\""));
    assert!(!linked.contains("rr-cite--static"));
    assert!(linked.contains("Rust reference"));
    assert!(!linked.contains("fallback"));
}

#[test]
fn menu_row_preserves_tone_close_metadata_and_icon_layout() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::MenuRow {
            danger: true,
            close_on_click: false,
            icon: rsx! { span { "icon" } },
            "Delete"
        }
    });
    assert!(html.contains("role=\"menuitem\""));
    assert!(html.contains("tabindex=\"-1\""));
    assert!(html.contains("data-close-on-click=\"false\""));
    assert!(html.contains("text-danger"));
    assert!(html.contains("flex size-4 shrink-0 items-center justify-center"));
    assert!(html.contains("icon"));
    assert!(html.contains("Delete"));

    let default_html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::MenuRow {
            icon: rsx! { span { "icon" } },
            "Open"
        }
    });
    assert!(default_html.contains("data-close-on-click=\"true\""));
    assert!(default_html.contains("text-fg"));
}
