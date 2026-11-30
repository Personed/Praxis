use dioxus::prelude::*;
use modus_ui_kit::{
    ReadOnlyPill, SettingsListFrame, SettingsNotice, SettingsNoticeTone, SettingsPageHeader,
    SettingsRowFrame, SettingsSectionFrame, SwitchControlFrame, ToggleFieldFrame,
};

#[test]
fn settings_notice_and_header_match_react_frames() {
    let danger = dioxus_ssr::render_element(rsx! {
        SettingsNotice {
            tone: SettingsNoticeTone::Danger,
            class_name: "mt-0.5".to_string(),
            "Save failed"
        }
    });
    assert!(danger.contains("text-xs leading-4 text-danger mt-0.5"));
    assert!(danger.contains(r#"data-settings-notice="danger""#));
    assert!(danger.contains(r#"role="alert""#));
    assert!(danger.contains(">Save failed</p>"));

    let muted = dioxus_ssr::render_element(rsx! {
        SettingsNotice { tone: SettingsNoticeTone::Muted, "Saved" }
    });
    assert!(muted.contains(r#"data-settings-notice="muted""#));
    assert!(!muted.contains("role="));

    let header = dioxus_ssr::render_element(rsx! {
        SettingsPageHeader {
            title: "General".to_string(),
            actions: rsx! { button { "Edit" } },
        }
    });
    assert!(header.contains("flex flex-wrap items-center justify-between gap-4 pb-1"));
    assert!(header.contains(">General</h2>"));
    assert!(header.contains("flex shrink-0 items-center gap-2"));
    assert!(header.contains(">Edit</button>"));
}

#[test]
fn settings_section_list_row_and_pill_match_react_frames() {
    let html = dioxus_ssr::render_element(rsx! {
        SettingsSectionFrame {
            title: "Workspace".to_string(),
            actions: rsx! { button { "Add" } },
            notice: rsx! { "Check this" },
            notice_tone: SettingsNoticeTone::Warning,
            SettingsListFrame {
                SettingsRowFrame {
                    title: rsx! { "Ask missing target" },
                    notice: rsx! { "Permission error" },
                    notice_tone: SettingsNoticeTone::Danger,
                    control: rsx! { span { "control" } },
                }
            }
        }
    });
    assert!(html.contains(r#"data-settings-section="""#));
    assert!(html.contains(">Workspace</h3>"));
    assert!(html.contains(r#"data-settings-notice="warning""#));
    assert!(html.contains("settings-group flex flex-col gap-0.5 p-1"));
    assert!(html.contains(r#"data-settings-list="""#));
    assert!(html.contains("settings-row flex min-h-12 flex-wrap items-center"));
    assert!(html.contains(r#"data-settings-row="""#));
    assert!(html.contains(">Ask missing target</h3>"));
    assert!(html.contains("text-xs leading-4 text-danger mt-0.5"));
    assert!(html.contains(">control</span>"));

    let pill = dioxus_ssr::render_element(rsx! {
        ReadOnlyPill { text: "v1".to_string() }
    });
    assert!(pill.contains("rounded-full bg-chip px-2.5 py-1 text-xs text-fg-muted tabular-nums"));
    assert!(pill.contains(">v1</span>"));
}

#[test]
fn switch_and_toggle_frames_match_base_ui_settled_state() {
    let checked = dioxus_ssr::render_element(rsx! {
        SwitchControlFrame {
            aria_label: "Remember".to_string(),
            checked: true,
            disabled: true,
        }
    });
    assert!(checked.contains(r#"aria-label="Remember""#));
    assert!(checked.contains(r#"aria-checked="true""#));
    assert!(checked.contains(r#"role="switch""#));
    assert!(checked.contains("relative flex h-5 w-9 shrink-0 items-center rounded-full"));
    assert!(checked.contains("data-checked=\"\""));
    assert!(checked.contains("data-disabled=\"\""));
    assert!(!checked.contains("data-unchecked=\"\""));
    assert!(checked.contains("data-[checked]:translate-x-4 data-[checked]:bg-on-accent"));

    let unchecked = dioxus_ssr::render_element(rsx! {
        ToggleFieldFrame {
            label: "Enable".to_string(),
            checked: false,
        }
    });
    assert!(unchecked.contains("flex items-center justify-between gap-4 py-1"));
    assert!(unchecked.contains(">Enable</span>"));
    assert!(unchecked.contains(r#"aria-checked="false""#));
    assert!(unchecked.contains("data-unchecked=\"\""));
    assert!(!unchecked.contains("data-checked=\"\""));
}

#[test]
fn settings_field_and_select_field_match_react_wrappers() {
    let field = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::SettingsFieldFrame {
            label: "API key".to_string(),
            value: "secret".to_string(),
            placeholder: "Paste key".to_string(),
            input_type: "password".to_string(),
            auto_complete: "off".to_string(),
            description: "Stored locally".to_string(),
            mono: true,
        }
    });
    assert!(field.contains(r#"<label class="grid gap-2">"#));
    assert!(field.contains(">API key</span>"));
    assert!(field.contains(r#"autocomplete="off""#));
    assert!(field.contains("font-mono"));
    assert!(field.contains(r#"placeholder="Paste key""#));
    assert!(field.contains(r#"type="password""#));
    assert!(field.contains(r#"value="secret""#));
    assert!(field.contains(">Stored locally</span>"));

    let select = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::SelectFieldFrame {
            label: "Language".to_string(),
            label_hidden: true,
            value: "system".to_string(),
            options: vec![modus_ui_kit::SelectControlOption::new("System", "system")],
        }
    });
    assert!(select.contains(r#"<div class="grid gap-2">"#));
    assert!(select.contains(r#"class="sr-only">Language</span>"#));
    assert!(select.contains(r#"role="combobox""#));
    assert!(select.contains(r#"aria-label="Language""#));
    assert!(select.contains(">System</span>"));
}

#[test]
fn settings_segmented_frame_matches_settled_active_state() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::SettingsSegmentedFrame {
            label: "Theme".to_string(),
            value: "dark".to_string(),
            options: vec![
                modus_ui_kit::SettingsSegmentedOption {
                    value: "light".to_string(),
                    label: "Light".to_string(),
                    title: Some("Light theme".to_string()),
                    icon: None,
                },
                modus_ui_kit::SettingsSegmentedOption {
                    value: "dark".to_string(),
                    label: "Dark".to_string(),
                    title: None,
                    icon: None,
                },
            ],
        }
    });
    assert!(html.contains(r#"aria-label="Theme""#));
    assert!(html.contains("flex min-w-0 items-center gap-0.5 rounded-lg bg-chip p-0.5"));
    assert!(html.contains(r#"aria-pressed="false""#));
    assert!(html.contains(r#"aria-pressed="true""#));
    assert!(html.contains(r#"title="Light theme""#));
    assert!(html.contains(r#"data-settings-selected="""#));
    assert!(html.contains("absolute inset-0 rounded-md bg-selected"));
    assert!(html.contains("text-(--accent-text,var(--color-accent))"));
    assert!(html.contains(">Light</span>"));
    assert!(html.contains(">Dark</span>"));

    let disabled = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::SettingsSegmentedFrame {
            label: "Theme".to_string(),
            value: "light".to_string(),
            disabled: true,
            options: vec![modus_ui_kit::SettingsSegmentedOption {
                value: "light".to_string(),
                label: "Light".to_string(),
                title: None,
                icon: None,
            }],
        }
    });
    assert!(disabled.contains("opacity-50"));
    assert!(disabled.contains("disabled"));
}
