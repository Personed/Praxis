//! Controlled Dioxus composite for the personalization settings panel.
//!
//! Persistence, file opening, localization, working-state animation and IPC
//! remain host-owned. The frame renders the behavior-preserving chrome for the
//! custom-instructions editor and the instruction-file status rows, mirroring
//! `features/settings/sections/personalization.tsx` visual structure.

use dioxus::prelude::*;

use crate::{
    ReadOnlyPill, SettingsListFrame, SettingsNotice, SettingsNoticeTone, SettingsPageHeader,
    SettingsRowFrame, SettingsSectionFrame, TablerGlyph, TablerIcon,
};

/// Header actions: open-file and save buttons with the exact React chrome.
#[component]
pub fn PersonalizationActionsFrame(
    open_file_label: String,
    save_label: String,
    open_disabled: bool,
    save_disabled: bool,
    saving: bool,
    on_open: Option<EventHandler<()>>,
    on_save: Option<EventHandler<()>>,
) -> Element {
    let open_disabled = open_disabled || on_open.is_none();
    let save_disabled = save_disabled || on_save.is_none();
    rsx! {
        button {
            class: "flex h-8 items-center gap-1.5 rounded-md bg-chip px-2.5 text-xs text-fg transition-colors hover:bg-chip-strong disabled:opacity-40",
            disabled: open_disabled,
            r#type: "button",
            onclick: move |_| {
                if let Some(handler) = &on_open {
                    handler.call(());
                }
            },
            TablerIcon {
                name: TablerGlyph::FileText,
                size: 14,
                stroke: "1.7".to_string(),
            }
            "{open_file_label}"
        }
        button {
            class: "flex h-8 items-center gap-1.5 rounded-md bg-accent px-2.5 text-on-accent text-xs transition-colors hover:bg-accent/90 disabled:opacity-40",
            disabled: save_disabled,
            r#type: "button",
            onclick: move |_| {
                if let Some(handler) = &on_save {
                    handler.call(());
                }
            },
            TablerIcon {
                name: TablerGlyph::Check,
                size: 13,
                stroke: "2".to_string(),
            }
            if saving {
                span { "data-working": "true", "{save_label}" }
            } else {
                "{save_label}"
            }
        }
    }
}

/// The custom-instructions textarea with the exact React classes. Editing,
/// placeholder localization and focus behavior are host-driven.
#[component]
pub fn PersonalizationEditorFrame(
    section_title: String,
    value: String,
    placeholder: String,
    disabled: bool,
    on_input: Option<EventHandler<String>>,
) -> Element {
    rsx! {
        SettingsSectionFrame {
            title: section_title,
            textarea {
                class: "scroll-thin min-h-[320px] resize-y settings-group px-4 py-3 font-mono text-sm text-fg leading-6 outline-none placeholder:text-fg-faint focus:border-focus-ring/60 focus:ring-2 focus:ring-focus-ring/35 disabled:opacity-60",
                disabled,
                placeholder,
                value,
                oninput: move |event| {
                    if let Some(handler) = &on_input {
                        handler.call(event.value());
                    }
                },
            }
        }
    }
}

/// One instruction-file status row with a read-only pill control.
#[component]
pub fn PersonalizationStatusRowFrame(title: String, pill: String, notice: String) -> Element {
    rsx! {
        SettingsRowFrame {
            control: rsx! {
                ReadOnlyPill { text: pill }
            },
            notice: rsx! { "{notice}" },
            title: rsx! { "{title}" },
        }
    }
}

/// The full personalization panel frame. `error`/`message` are pre-localized
/// by the host; the disclosure chrome for instruction files stays host-owned
/// until the disclosure primitive migrates, so the status rows are composed
/// directly inside the list frame here.
#[component]
pub fn PersonalizationPanelFrame(
    title: String,
    open_file_label: String,
    save_label: String,
    open_disabled: bool,
    save_disabled: bool,
    saving: bool,
    error: Option<String>,
    message: Option<String>,
    section_title: String,
    value: String,
    placeholder: String,
    editor_disabled: bool,
    on_open: Option<EventHandler<()>>,
    on_save: Option<EventHandler<()>>,
    on_input: Option<EventHandler<String>>,
    status_rows: Option<Vec<(String, String, String)>>,
) -> Element {
    rsx! {
        SettingsPageHeader {
            title,
            actions: rsx! {
                PersonalizationActionsFrame {
                    open_file_label,
                    save_label,
                    open_disabled,
                    save_disabled,
                    saving,
                    on_open,
                    on_save,
                }
            },
        }
        if let Some(error) = error {
            SettingsNotice {
                tone: SettingsNoticeTone::Danger,
                class_name: "-mt-4".to_string(),
                "{error}"
            }
        }
        if let Some(message) = message {
            SettingsNotice {
                tone: SettingsNoticeTone::Success,
                class_name: "-mt-4".to_string(),
                "{message}"
            }
        }
        PersonalizationEditorFrame {
            section_title,
            value,
            placeholder,
            disabled: editor_disabled,
            on_input,
        }
        if let Some(rows) = status_rows {
            SettingsListFrame {
                for (row_title, pill, notice) in rows {
                    PersonalizationStatusRowFrame {
                        title: row_title,
                        pill,
                        notice,
                    }
                }
            }
        }
    }
}
