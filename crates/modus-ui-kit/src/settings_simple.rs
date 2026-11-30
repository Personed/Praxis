//! Controlled Dioxus composites for the simplest settings sections.
//!
//! Permission/language persistence, localization, live menu rebuilds, and IPC
//! remain host-owned. These frames compose the already-migrated settings
//! primitives into behavior-preserving rows.

use dioxus::prelude::*;

use crate::{
    SelectControlOption, SelectFieldFrame, SettingsListFrame, SettingsNoticeTone, SettingsRowFrame,
    SwitchControlFrame,
};

/// General settings row controlling whether Build mode asks for a missing target.
#[component]
pub fn AskMissingTargetSettingFrame(
    title: String,
    enabled: bool,
    saving: bool,
    error: Option<String>,
    on_checked_change: Option<EventHandler<bool>>,
) -> Element {
    rsx! {
        SettingsRowFrame {
            control: rsx! {
                SwitchControlFrame {
                    aria_label: title.clone(),
                    checked: enabled,
                    disabled: saving,
                    on_checked_change,
                }
            },
            notice: error.map(|error| rsx! { "{error}" }),
            notice_tone: SettingsNoticeTone::Danger,
            title: rsx! { "{title}" },
        }
    }
}

/// General > Language row. `options` are pre-localized by the host because
/// system-language resolution and native names belong to the runtime contract.
#[component]
pub fn LanguageSettingFrame(
    title: String,
    options: Vec<SelectControlOption>,
    value: String,
    disabled: bool,
    error: Option<String>,
    open: Option<bool>,
    on_value_change: Option<EventHandler<String>>,
) -> Element {
    rsx! {
        SettingsListFrame {
            SettingsRowFrame {
                control: rsx! {
                    div { class: "w-56",
                        SelectFieldFrame {
                            disabled,
                            label: title.clone(),
                            label_hidden: true,
                            on_value_change,
                            open,
                            options,
                            value,
                        }
                    }
                },
                notice: error.map(|error| rsx! { "{error}" }),
                notice_tone: SettingsNoticeTone::Danger,
                title: rsx! { "{title}" },
            }
        }
    }
}

/// Providers > default model row. Model grouping/availability projection is
/// already shared with Rust contracts; persistence and provider loading stay in the host.
#[component]
pub fn DefaultModelSettingFrame(
    title: String,
    options: Vec<SelectControlOption>,
    groups: Vec<crate::SelectControlGroup>,
    value: Option<String>,
    placeholder: String,
    disabled: bool,
    open: Option<bool>,
    on_value_change: Option<EventHandler<String>>,
) -> Element {
    rsx! {
        SettingsListFrame {
            SettingsRowFrame {
                control: rsx! {
                    SelectFieldFrame {
                        disabled,
                        groups,
                        label: title.clone(),
                        label_hidden: true,
                        on_value_change,
                        open,
                        options,
                        placeholder,
                        trigger_class_name: "flex h-8 w-[min(320px,calc(100vw-48px))] min-w-[180px] items-center justify-between gap-2 rounded-md border border-hairline bg-canvas px-2 text-sm text-fg outline-none transition-colors hover:border-hairline-strong focus-visible:border-focus-ring/60 focus-visible:ring-2 focus-visible:ring-focus-ring/35 data-popup-open:border-hairline-strong".to_string(),
                        value,
                    }
                },
                title: rsx! { "{title}" },
            }
        }
    }
}
