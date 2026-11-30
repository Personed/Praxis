use dioxus::prelude::*;
use modus_ui_contracts::{encode_select_control_value, select_control_model};
use serde_json::{Value, json};

pub const SELECT_CONTROL_TRIGGER_CLASS: &str = "flex h-10 w-full items-center justify-between gap-3 rounded-md border border-hairline bg-canvas px-3 text-sm text-fg outline-none transition-colors hover:border-hairline-strong focus-visible:border-focus-ring/60 focus-visible:ring-2 focus-visible:ring-focus-ring/35 data-popup-open:border-hairline-strong";
pub const SELECT_CONTROL_POPUP_CLASS: &str = "scroll-thin origin-(--transform-origin) max-h-[min(20rem,var(--available-height))] min-w-[var(--anchor-width)] overflow-y-auto popup-chrome p-1 transition-[transform,opacity] duration-(--motion-duration-fast) data-[side=bottom]:data-ending-style:translate-y-[-4px] data-[side=bottom]:data-starting-style:translate-y-[-4px] data-[side=top]:data-ending-style:translate-y-[4px] data-[side=top]:data-starting-style:translate-y-[4px] data-ending-style:opacity-0 data-starting-style:opacity-0";
pub const SELECT_CONTROL_ITEM_CLASS: &str = "grid h-8 cursor-default grid-cols-[minmax(0,1fr)_16px] items-center gap-2 rounded-md px-2 text-sm text-fg-muted outline-none select-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 data-highlighted:bg-hover data-highlighted:text-fg";
pub const SELECT_CONTROL_GROUP_LABEL_CLASS: &str =
    "px-2 pt-2 pb-1 font-medium text-2xs text-fg-muted first:pt-1";
const HIDDEN_INPUT_STYLE: &str = "clip-path: inset(50%); overflow: hidden; white-space: nowrap; border: 0px; padding: 0px; width: 1px; height: 1px; margin: -1px; position: absolute;";

/// One selectable option, matching `SelectControlOption`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SelectControlOption {
    pub label: String,
    pub value: String,
    pub disabled: bool,
    pub lang: Option<String>,
}

impl SelectControlOption {
    pub fn new(label: impl Into<String>, value: impl Into<String>) -> Self {
        Self {
            label: label.into(),
            value: value.into(),
            ..Self::default()
        }
    }

    fn to_json(&self) -> Value {
        json!({ "label": self.label, "value": self.value })
    }
}

/// Labelled option group, matching `SelectControlGroup`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SelectControlGroup {
    pub key: Option<String>,
    pub label: String,
    pub options: Vec<SelectControlOption>,
}

/// Controlled selection state projected through the shared contract model.
#[derive(Clone, Debug, PartialEq)]
pub struct SelectControlState {
    /// Encoded selected value (`EMPTY_SELECT_OPTION` for an empty-string option).
    pub selected_value: Option<String>,
    pub label: String,
    pub has_empty_option: bool,
}

pub fn select_control_state(
    options: &[SelectControlOption],
    groups: &[SelectControlGroup],
    value: Option<&str>,
    placeholder: &str,
) -> SelectControlState {
    let options_json = Value::Array(options.iter().map(SelectControlOption::to_json).collect());
    let groups_json = Value::Array(
        groups
            .iter()
            .map(|group| {
                json!({
                    "label": group.label,
                    "options": group.options.iter().map(SelectControlOption::to_json).collect::<Vec<_>>(),
                })
            })
            .collect(),
    );
    let model = select_control_model(&options_json, &groups_json, value, placeholder);
    SelectControlState {
        selected_value: model["selectedValue"].as_str().map(str::to_string),
        label: model["label"].as_str().unwrap_or_default().to_string(),
        has_empty_option: model["hasEmptyOption"].as_bool().unwrap_or(false),
    }
}

#[component]
fn ChevronDownIcon() -> Element {
    rsx! {
        svg {
            xmlns: "http://www.w3.org/2000/svg",
            width: "14",
            height: "14",
            view_box: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            stroke_width: "1.8",
            stroke_linecap: "round",
            stroke_linejoin: "round",
            class: "tabler-icon tabler-icon-chevron-down shrink-0 text-fg-faint",
            path { d: "M6 9l6 6l6 -6" }
        }
    }
}

#[component]
fn CheckIcon() -> Element {
    rsx! {
        svg {
            xmlns: "http://www.w3.org/2000/svg",
            width: "13",
            height: "13",
            view_box: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            stroke_width: "2",
            stroke_linecap: "round",
            stroke_linejoin: "round",
            class: "tabler-icon tabler-icon-check",
            path { d: "M5 12l5 5l10 -10" }
        }
    }
}

#[component]
fn SelectControlItem(
    option: SelectControlOption,
    selected: bool,
    highlighted: bool,
    on_value_change: Option<EventHandler<String>>,
) -> Element {
    let disabled = option.disabled;
    let value = option.value.clone();
    let click = move |_event: MouseEvent| {
        if disabled {
            return;
        }
        if let Some(handler) = on_value_change {
            handler.call(value.clone());
        }
    };
    rsx! {
        div {
            "data-selected": if selected { "" },
            "data-disabled": if disabled { "" },
            "data-highlighted": if highlighted { "" },
            "data-value": encode_select_control_value(&option.value),
            role: "option",
            aria_disabled: if disabled { "true" },
            aria_selected: if selected { "true" } else { "false" },
            tabindex: if selected { "0" } else { "-1" },
            class: SELECT_CONTROL_ITEM_CLASS,
            onclick: click,
            div { lang: option.lang.clone(), class: "min-w-0 truncate", "{option.label}" }
            span { class: "flex justify-center text-fg",
                if selected {
                    span { "data-selected": "", aria_hidden: "true", CheckIcon {} }
                }
            }
        }
    }
}

/// Controlled static frame of `SelectControl`: combobox trigger, hidden form
/// input, and (when `open`) the listbox with options and groups.
///
/// Selection state (empty-option sentinel, encoded value, display label) comes
/// from the shared `modus_ui_contracts::select_control_model`. Base UI's
/// portal, focus guards, inert backdrop, floating positioning, typeahead and
/// keyboard highlight movement, and popup motion stay host-bound; the host
/// passes `open`/`highlighted` and receives decoded values through
/// `on_value_change` when an enabled option is clicked.
#[component]
pub fn SelectControl(
    options: Vec<SelectControlOption>,
    groups: Option<Vec<SelectControlGroup>>,
    value: Option<String>,
    placeholder: Option<String>,
    aria_label: Option<String>,
    class: Option<String>,
    disabled: Option<bool>,
    form: Option<String>,
    id: Option<String>,
    name: Option<String>,
    required: Option<bool>,
    test_id: Option<String>,
    open: Option<bool>,
    highlighted: Option<String>,
    list_id: Option<String>,
    on_value_change: Option<EventHandler<String>>,
) -> Element {
    let groups = groups.unwrap_or_default();
    let disabled = disabled.unwrap_or(false);
    let required = required.unwrap_or(false);
    let open = open.unwrap_or(false) && !disabled;
    let list_id = list_id.unwrap_or_else(|| {
        id.as_ref()
            .map(|id| format!("{id}-list"))
            .unwrap_or_else(|| "select-control-list".to_string())
    });
    let state = select_control_state(
        &options,
        &groups,
        value.as_deref(),
        placeholder.as_deref().unwrap_or(""),
    );
    let placeholder_shown = state.selected_value.is_none();
    let selected = state.selected_value.clone();
    let highlighted = highlighted
        .map(|value| encode_select_control_value(&value))
        .or_else(|| selected.clone());
    let trigger_class = class.unwrap_or_else(|| SELECT_CONTROL_TRIGGER_CLASS.to_string());
    let is_selected = |option: &SelectControlOption| {
        selected.as_deref() == Some(encode_select_control_value(&option.value).as_str())
    };
    let is_highlighted = |option: &SelectControlOption| {
        highlighted.as_deref() == Some(encode_select_control_value(&option.value).as_str())
    };
    let hidden_value = selected.clone().unwrap_or_default();

    rsx! {
        button {
            r#type: "button",
            "data-disabled": if disabled { "" },
            "data-placeholder": if placeholder_shown { "" },
            tabindex: if disabled { "-1" } else { "0" },
            disabled: if disabled { true },
            id: id.clone(),
            role: "combobox",
            aria_expanded: if open { "true" } else { "false" },
            aria_haspopup: "listbox",
            aria_required: if required { "true" },
            aria_label,
            "data-testid": test_id,
            class: trigger_class,
            "data-popup-open": if open { "" },
            "data-popup-side": if open { "bottom" },
            aria_controls: if open { list_id.clone() },
            span { "data-placeholder": if placeholder_shown { "" }, "{state.label}" }
            span { aria_hidden: "true", "data-popup-open": if open { "" }, ChevronDownIcon {} }
        }
        input {
            form,
            disabled: if disabled { true },
            required: if required { true },
            style: HIDDEN_INPUT_STYLE,
            tabindex: "-1",
            aria_hidden: "true",
            value: hidden_value,
            name,
        }
        if open {
            div {
                "data-open": "",
                "data-side": "bottom",
                "data-align": "start",
                role: "presentation",
                div {
                    "data-open": "",
                    "data-side": "bottom",
                    "data-align": "start",
                    tabindex: "-1",
                    role: "listbox",
                    id: list_id.clone(),
                    class: SELECT_CONTROL_POPUP_CLASS,
                    for option in options.iter() {
                        SelectControlItem {
                            key: "{option.value}",
                            option: option.clone(),
                            selected: is_selected(option),
                            highlighted: is_highlighted(option),
                            on_value_change,
                        }
                    }
                    for (index, group) in groups.iter().enumerate() {
                        div {
                            key: "{group.key.clone().unwrap_or_else(|| group.label.clone())}",
                            role: "group",
                            aria_labelledby: format!("{list_id}-group-{index}"),
                            div {
                                id: format!("{list_id}-group-{index}"),
                                aria_hidden: "true",
                                class: SELECT_CONTROL_GROUP_LABEL_CLASS,
                                "{group.label}"
                            }
                            for option in group.options.iter() {
                                SelectControlItem {
                                    key: "{option.value}",
                                    option: option.clone(),
                                    selected: is_selected(option),
                                    highlighted: is_highlighted(option),
                                    on_value_change,
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
