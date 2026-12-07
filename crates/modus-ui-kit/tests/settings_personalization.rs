use dioxus::prelude::*;
use modus_ui_kit::{
    PersonalizationActionsFrame, PersonalizationEditorFrame, PersonalizationPanelFrame,
    PersonalizationStatusRowFrame,
};

#[test]
fn personalization_actions_match_react_chrome() {
    let html = dioxus_ssr::render_element(rsx! {
        PersonalizationActionsFrame {
            open_file_label: "Open file".to_string(),
            save_label: "Save".to_string(),
            open_disabled: false,
            save_disabled: true,
            saving: false,
        }
    });
    assert!(html.contains("bg-chip px-2.5 text-xs text-fg transition-colors hover:bg-chip-strong"));
    assert!(html.contains("bg-accent px-2.5 text-on-accent text-xs"));
    assert!(html.contains("tabler-icon-file-text"));
    assert!(html.contains("tabler-icon-check"));
    assert!(html.contains(">Open file</button>") || html.contains("Open file"));
    assert!(html.contains("disabled"), "save disabled state must render");
}

#[test]
fn personalization_editor_matches_react_textarea_chrome() {
    let html = dioxus_ssr::render_element(rsx! {
        PersonalizationEditorFrame {
            section_title: "Custom instructions".to_string(),
            value: "draft text".to_string(),
            placeholder: "Write instructions".to_string(),
            disabled: false,
        }
    });
    assert!(html.contains("scroll-thin min-h-[320px] resize-y settings-group"));
    assert!(html.contains("font-mono text-sm text-fg leading-6"));
    assert!(html.contains("focus:ring-2 focus:ring-focus-ring/35"));
    assert!(html.contains("placeholder=\"Write instructions\""));
    assert!(html.contains("draft text"));
}

#[test]
fn personalization_status_row_renders_pill_title_and_notice() {
    let html = dioxus_ssr::render_element(rsx! {
        PersonalizationStatusRowFrame {
            title: "Active file".to_string(),
            pill: "Override".to_string(),
            notice: "/home/user/AGENTS.override.md".to_string(),
        }
    });
    assert!(html.contains("Active file"));
    assert!(html.contains("Override"));
    assert!(html.contains("AGENTS.override.md"));
}

#[test]
fn personalization_panel_composes_header_notices_editor_and_rows() {
    let html = dioxus_ssr::render_element(rsx! {
        PersonalizationPanelFrame {
            title: "Personalization".to_string(),
            open_file_label: "Open file".to_string(),
            save_label: "Save".to_string(),
            open_disabled: false,
            save_disabled: false,
            saving: false,
            error: Some("save failed".to_string()),
            message: Some("Saved".to_string()),
            section_title: "Custom instructions".to_string(),
            value: "draft".to_string(),
            placeholder: "instructions".to_string(),
            editor_disabled: false,
            status_rows: Some(vec![
                (
                    "Active file".to_string(),
                    "Override".to_string(),
                    "/tmp/active.md".to_string(),
                ),
                (
                    "AGENTS override".to_string(),
                    "Active".to_string(),
                    "/tmp/override.md".to_string(),
                ),
            ]),
        }
    });
    assert!(html.contains("Personalization"));
    assert!(html.contains("save failed"));
    assert!(
        html.contains("data-settings-notice=\"success\""),
        "html: {html}"
    );
    assert!(html.contains("tabler-icon-file-text"));
    assert!(html.contains("/tmp/active.md"));
    assert!(html.contains("/tmp/override.md"));
}

#[test]
fn personalization_panel_without_rows_or_notices_stays_clean() {
    let html = dioxus_ssr::render_element(rsx! {
        PersonalizationPanelFrame {
            title: "Personalization".to_string(),
            open_file_label: "Open file".to_string(),
            save_label: "Save".to_string(),
            open_disabled: true,
            save_disabled: true,
            saving: true,
            error: None,
            message: None,
            section_title: "Custom instructions".to_string(),
            value: String::new(),
            placeholder: "instructions".to_string(),
            editor_disabled: true,
            status_rows: None,
        }
    });
    assert!(!html.contains("data-settings-notice"));
    assert!(
        html.contains("data-working=\"true\""),
        "saving state must render: {html}"
    );
}

#[test]
fn personalization_actions_disable_buttons_without_handlers() {
    let html = dioxus_ssr::render_element(rsx! {
        PersonalizationActionsFrame {
            open_file_label: "Open file".to_string(),
            save_label: "Save".to_string(),
            open_disabled: false,
            save_disabled: false,
            saving: false,
        }
    });
    let buttons: Vec<&str> = html.split("<button").skip(1).collect();
    assert_eq!(buttons.len(), 2, "both action buttons must render: {html}");
    for button in buttons {
        assert!(
            button.contains("disabled"),
            "a control without a working action must render disabled: {html}"
        );
    }
}
