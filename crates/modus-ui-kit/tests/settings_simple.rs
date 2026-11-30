use dioxus::prelude::*;
use modus_ui_kit::{AskMissingTargetSettingFrame, LanguageSettingFrame, SelectControlOption};

#[test]
fn ask_missing_target_frame_matches_settings_row() {
    let html = dioxus_ssr::render_element(rsx! {
        AskMissingTargetSettingFrame {
            title: "Ask what to change".to_string(),
            enabled: true,
            saving: false,
        }
    });
    assert!(html.contains("settings-row flex min-h-12"));
    assert!(html.contains(">Ask what to change</h3>"));
    assert!(html.contains(r#"aria-label="Ask what to change""#));
    assert!(html.contains(r#"aria-checked="true""#));
    assert!(!html.contains("data-disabled=\"\""));

    let error = dioxus_ssr::render_element(rsx! {
        AskMissingTargetSettingFrame {
            title: "Ask what to change".to_string(),
            enabled: false,
            saving: true,
            error: "Permission save failed".to_string(),
        }
    });
    assert!(error.contains(r#"aria-checked="false""#));
    assert!(error.contains("data-disabled=\"\""));
    assert!(error.contains(r#"data-settings-notice="danger""#));
    assert!(error.contains("Permission save failed"));
}

#[test]
fn language_setting_frame_matches_select_row() {
    let html = dioxus_ssr::render_element(rsx! {
        LanguageSettingFrame {
            title: "Language".to_string(),
            value: "system".to_string(),
            disabled: false,
            options: vec![
                SelectControlOption::new("System", "system"),
                SelectControlOption {
                    label: "Português (Brasil)".to_string(),
                    value: "pt".to_string(),
                    disabled: false,
                    lang: Some("pt".to_string()),
                },
            ],
        }
    });
    assert!(html.contains("settings-group flex flex-col gap-0.5 p-1"));
    assert!(html.contains("settings-row flex min-h-12"));
    assert!(html.contains(">Language</h3>"));
    assert!(html.contains("w-56"));
    assert!(html.contains("sr-only"));
    assert!(html.contains("System"));

    let error = dioxus_ssr::render_element(rsx! {
        LanguageSettingFrame {
            title: "Language".to_string(),
            value: "system".to_string(),
            disabled: true,
            error: "Language save failed".to_string(),
            options: vec![SelectControlOption::new("System", "system")],
        }
    });
    assert!(error.contains(r#"data-settings-notice="danger""#));
    assert!(error.contains("Language save failed"));
}

#[test]
fn default_model_setting_matches_grouped_select_row() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::DefaultModelSettingFrame {
            title: "Default model".to_string(),
            value: "gpt-5".to_string(),
            placeholder: "Choose model".to_string(),
            disabled: false,
            open: true,
            options: vec![],
            groups: vec![modus_ui_kit::SelectControlGroup {
                key: Some("openai".to_string()),
                label: "OpenAI".to_string(),
                options: vec![SelectControlOption::new("GPT-5", "gpt-5")],
            }],
        }
    });
    assert!(html.contains("settings-group flex flex-col gap-0.5 p-1"));
    assert!(html.contains("settings-row flex min-h-12"));
    assert!(html.contains(">Default model</h3>"));
    assert!(html.contains("w-[min(320px,calc(100vw-48px))]"));
    assert!(html.contains("OpenAI"));
    assert!(html.contains("GPT-5"));
}
