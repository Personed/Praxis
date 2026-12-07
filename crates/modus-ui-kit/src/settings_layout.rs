use dioxus::prelude::*;

use crate::{SelectControl, SelectControlGroup, SelectControlOption, joined_class};

/// Notice tone used by Settings rows and sections.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum SettingsNoticeTone {
    #[default]
    Muted,
    Warning,
    Danger,
    Success,
}

impl SettingsNoticeTone {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Muted => "muted",
            Self::Warning => "warning",
            Self::Danger => "danger",
            Self::Success => "success",
        }
    }

    fn class(self) -> &'static str {
        match self {
            Self::Muted => "text-fg-muted",
            Self::Warning => "text-(--color-dialog-warning)",
            Self::Danger => "text-danger",
            Self::Success => "text-success",
        }
    }
}

fn call_change(handler: Option<EventHandler<bool>>, checked: bool) {
    if let Some(handler) = handler {
        handler.call(checked);
    }
}

/// The only extra explanatory line a settings row/section may carry.
#[component]
pub fn SettingsNotice(
    children: Element,
    tone: Option<SettingsNoticeTone>,
    class_name: Option<String>,
    role: Option<String>,
) -> Element {
    let tone = tone.unwrap_or_default();
    let class_name = joined_class([
        "text-xs leading-4",
        tone.class(),
        class_name.as_deref().unwrap_or_default(),
    ]);
    let role = role.or_else(|| (tone == SettingsNoticeTone::Danger).then(|| "alert".to_string()));
    if let Some(role) = role {
        rsx! {
            p {
                class: class_name,
                "data-settings-notice": tone.as_str(),
                role,
                {children}
            }
        }
    } else {
        rsx! {
            p {
                class: class_name,
                "data-settings-notice": tone.as_str(),
                {children}
            }
        }
    }
}

/// Header of a settings page. Actions remain host-provided slots.
#[component]
pub fn SettingsPageHeader(title: String, actions: Option<Element>) -> Element {
    rsx! {
        header { class: "flex flex-wrap items-center justify-between gap-4 pb-1",
            h2 { class: "min-w-0 text-base font-medium text-fg", "{title}" }
            if let Some(actions) = actions {
                div { class: "flex shrink-0 items-center gap-2", {actions} }
            }
        }
    }
}

/// Settled settings section frame. Enter/stagger motion is host-bound.
#[component]
pub fn SettingsSectionFrame(
    children: Element,
    title: Option<String>,
    actions: Option<Element>,
    notice: Option<Element>,
    notice_tone: Option<SettingsNoticeTone>,
) -> Element {
    rsx! {
        section {
            class: "flex flex-col gap-3",
            "data-settings-section": "",
            if title.is_some() || actions.is_some() {
                div { class: "flex min-w-0 items-center justify-between gap-3",
                    if let Some(title) = title {
                        h3 { class: "min-w-0 text-sm font-medium text-fg", "{title}" }
                    } else {
                        span {}
                    }
                    if let Some(actions) = actions {
                        div { class: "flex shrink-0 items-center gap-2", {actions} }
                    }
                }
            }
            if let Some(notice) = notice {
                SettingsNotice { tone: notice_tone, {notice} }
            }
            {children}
        }
    }
}

/// One glass group of settings rows.
#[component]
pub fn SettingsListFrame(children: Element, class_name: Option<String>) -> Element {
    let class_name = joined_class([
        "settings-group flex flex-col gap-0.5 p-1",
        class_name.as_deref().unwrap_or_default(),
    ]);
    rsx! {
        div {
            class: class_name,
            "data-settings-list": "",
            {children}
        }
    }
}

/// Settled row frame: title/control grid plus optional notice.
#[component]
pub fn SettingsRowFrame(
    title: Element,
    control: Element,
    notice: Option<Element>,
    notice_tone: Option<SettingsNoticeTone>,
) -> Element {
    rsx! {
        div {
            class: "settings-row flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2 rounded-md px-3 py-2.5",
            "data-settings-row": "",
            div { class: "min-w-0 flex-1 basis-48",
                h3 { class: "text-sm font-normal text-fg", {title} }
                if let Some(notice) = notice {
                    SettingsNotice {
                        class_name: "mt-0.5".to_string(),
                        tone: notice_tone,
                        {notice}
                    }
                }
            }
            div { class: "max-w-full shrink-0", {control} }
        }
    }
}

#[component]
pub fn ReadOnlyPill(text: String) -> Element {
    rsx! {
        span { class: "rounded-full bg-chip px-2.5 py-1 text-xs text-fg-muted tabular-nums",
            "{text}"
        }
    }
}

/// Static checked/unchecked switch surface. Base UI keyboard/pointer behavior
/// and the checked transition remain host-bound.
#[component]
pub fn SwitchControlFrame(
    aria_label: String,
    checked: bool,
    disabled: Option<bool>,
    on_checked_change: Option<EventHandler<bool>>,
) -> Element {
    let disabled = disabled.unwrap_or(false);
    let root_class = joined_class([
        "relative flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent bg-chip-strong px-0.5 outline-none transition-colors duration-(--motion-duration-base) ease-standard",
        "data-[checked]:bg-accent",
        "data-[unchecked]:hover:bg-chip-strong",
        "data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50",
        "focus-visible:ring-2 focus-visible:ring-focus-ring/50 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas",
    ]);
    let thumb_class = joined_class([
        "block size-4 rounded-full bg-fg-muted shadow-sm transition-[translate,background-color] duration-(--motion-duration-base) ease-standard motion-reduce:transition-colors",
        "data-[checked]:translate-x-4 data-[checked]:bg-on-accent",
        "data-[unchecked]:translate-x-0",
    ]);
    rsx! {
        button {
            aria_label: aria_label,
            class: root_class,
            aria_checked: if checked { "true" } else { "false" },
            "data-checked": if checked { Some("") } else { None },
            "data-unchecked": if checked { None } else { Some("") },
            "data-disabled": if disabled { Some("") } else { None },
            disabled,
            onclick: move |_| call_change(on_checked_change, !checked),
            role: "switch",
            r#type: "button",
            span {
                class: thumb_class,
                "data-checked": if checked { Some("") } else { None },
                "data-unchecked": if checked { None } else { Some("") },
            }
        }
    }
}

/// Text input field used by provider and settings forms.
#[component]
pub fn SettingsFieldFrame(
    label: String,
    value: String,
    placeholder: String,
    input_type: Option<String>,
    auto_complete: Option<String>,
    description: Option<String>,
    mono: Option<bool>,
    on_change: Option<EventHandler<String>>,
) -> Element {
    let class_name = joined_class([
        "h-10 w-full rounded-md border border-hairline bg-canvas px-3 text-sm text-fg outline-none placeholder:text-fg-faint transition-colors hover:border-hairline-strong focus:border-focus-ring/60 focus:ring-2 focus:ring-focus-ring/35",
        if mono.unwrap_or(false) {
            "font-mono"
        } else {
            ""
        },
    ]);
    rsx! {
        label { class: "grid gap-2",
            span { class: "text-xs text-fg-muted", "{label}" }
            input {
                autocomplete: auto_complete,
                class: class_name,
                oninput: move |event| {
                    if let Some(handler) = on_change {
                        handler.call(event.value());
                    }
                },
                placeholder,
                r#type: input_type.unwrap_or_else(|| "text".to_string()),
                value,
            }
            if let Some(description) = description {
                span { class: "text-xs leading-5 text-fg-muted", "{description}" }
            }
        }
    }
}

/// Settings wrapper around the shared controlled `SelectControl` frame.
#[component]
pub fn SelectFieldFrame(
    label: String,
    label_hidden: Option<bool>,
    options: Vec<SelectControlOption>,
    groups: Option<Vec<SelectControlGroup>>,
    value: Option<String>,
    placeholder: Option<String>,
    disabled: Option<bool>,
    trigger_class_name: Option<String>,
    open: Option<bool>,
    on_value_change: Option<EventHandler<String>>,
) -> Element {
    let label_class = if label_hidden.unwrap_or(false) {
        "sr-only"
    } else {
        "text-xs text-fg-muted"
    };
    rsx! {
        div { class: "grid gap-2",
            span { class: label_class, "{label}" }
            SelectControl {
                aria_label: label,
                class: trigger_class_name,
                disabled,
                groups,
                on_value_change,
                open,
                options,
                placeholder,
                value,
            }
        }
    }
}

/// Compact labeled switch row used by simple settings sections.
#[component]
pub fn ToggleFieldFrame(
    label: String,
    checked: bool,
    disabled: Option<bool>,
    on_checked_change: Option<EventHandler<bool>>,
) -> Element {
    rsx! {
        div { class: "flex items-center justify-between gap-4 py-1",
            span { class: "min-w-0 text-sm text-fg", "{label}" }
            SwitchControlFrame {
                aria_label: label,
                checked,
                disabled,
                on_checked_change,
            }
        }
    }
}

/// One segmented settings choice. `icon` is a host-rendered leaf slot.
#[derive(Clone, PartialEq)]
pub struct SettingsSegmentedOption {
    pub value: String,
    pub label: String,
    pub title: Option<String>,
    pub icon: Option<Element>,
}

/// Settled segmented choice row. The sliding indicator's shared-layout motion
/// is host-bound; SSR emits its resting span inside the active button.
#[component]
pub fn SettingsSegmentedFrame(
    label: String,
    options: Vec<SettingsSegmentedOption>,
    value: String,
    disabled: Option<bool>,
    on_change: Option<EventHandler<String>>,
) -> Element {
    let disabled = disabled.unwrap_or(false);
    let class_name = joined_class([
        "flex min-w-0 items-center gap-0.5 rounded-lg bg-chip p-0.5",
        if disabled { "opacity-50" } else { "" },
    ]);
    rsx! {
        fieldset {
            aria_label: label,
            class: class_name,
            for option in options {
                {
                    let active = option.value == value;
                    let button_class = joined_class([
                        "relative flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs outline-none transition-colors disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-focus-ring/50",
                        if active {
                            "text-(--accent-text,var(--color-accent))"
                        } else {
                            "text-fg-muted hover:text-fg"
                        },
                    ]);
                    let option_value = option.value.clone();
                    rsx! {
                        button {
                            aria_pressed: if active { "true" } else { "false" },
                            class: button_class,
                            disabled,
                            key: "{option.value}",
                            onclick: move |_| {
                                if let Some(handler) = on_change {
                                    handler.call(option_value.clone());
                                }
                            },
                            title: option.title.clone(),
                            r#type: "button",
                            if active {
                                span {
                                    aria_hidden: "true",
                                    class: "absolute inset-0 rounded-md bg-selected",
                                    "data-settings-selected": "",
                                }
                            }
                            span { class: "relative flex items-center gap-1.5",
                                if let Some(icon) = option.icon {
                                    {icon}
                                }
                                "{option.label}"
                            }
                        }
                    }
                }
            }
        }
    }
}
