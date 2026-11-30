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
