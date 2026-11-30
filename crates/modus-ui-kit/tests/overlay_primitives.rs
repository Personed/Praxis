use dioxus::prelude::*;
use modus_ui_kit::{
    ContentTransitionFrame, SELECT_CONTROL_GROUP_LABEL_CLASS, SELECT_CONTROL_ITEM_CLASS,
    SELECT_CONTROL_POPUP_CLASS, SELECT_CONTROL_TRIGGER_CLASS, SelectControl, SelectControlGroup,
    SelectControlOption, TooltipMotion, TooltipPopupFrame, TooltipSide, select_control_state,
    tooltip_popup_class,
};

const TOOLTIP_TSX: &str =
    include_str!("../../../apps/desktop/src/renderer/src/components/ui/Tooltip.tsx");
const SELECT_TSX: &str =
    include_str!("../../../apps/desktop/src/renderer/src/components/ui/SelectControl.tsx");

fn option(label: &str, value: &str) -> SelectControlOption {
    SelectControlOption::new(label, value)
}

fn sample_options() -> Vec<SelectControlOption> {
    vec![
        option("None", ""),
        SelectControlOption {
            lang: Some("pt".to_string()),
            ..option("A", "a")
        },
        option("B", "b"),
        SelectControlOption {
            disabled: true,
            ..option("C", "c")
        },
    ]
}

fn sample_groups() -> Vec<SelectControlGroup> {
    vec![SelectControlGroup {
        key: None,
        label: "More".to_string(),
        options: vec![option("D", "d")],
    }]
}

#[test]
fn class_contracts_match_react_sources() {
    for class in [
        TooltipMotion::Scale.class(),
        TooltipMotion::Fade.class(),
        "origin-(--transform-origin) popup-chrome px-2 py-1 text-fg text-xs",
    ] {
        assert!(TOOLTIP_TSX.contains(class), "Tooltip.tsx contains {class}");
    }
    for class in [
        SELECT_CONTROL_TRIGGER_CLASS,
        SELECT_CONTROL_POPUP_CLASS,
        SELECT_CONTROL_ITEM_CLASS,
        SELECT_CONTROL_GROUP_LABEL_CLASS,
        "min-w-0 truncate",
        "flex justify-center text-fg",
        "shrink-0 text-fg-faint",
    ] {
        assert!(
            SELECT_TSX.contains(class),
            "SelectControl.tsx contains {class}"
        );
    }
    assert!(TOOLTIP_TSX.contains("side = \"bottom\""));
    assert!(TOOLTIP_TSX.contains("sideOffset = 8"));
    assert!(TOOLTIP_TSX.contains("motion = \"scale\""));
}

#[test]
fn tooltip_popup_frame_matches_base_ui_open_dom() {
    let html = dioxus_ssr::render_element(rsx! {
        TooltipPopupFrame { content: rsx! { "tip" } }
    });
    assert_eq!(
        html,
        format!(
            "<div data-open=\"\" data-side=\"bottom\" data-align=\"center\" data-side-offset=\"8\" role=\"presentation\"><div data-open=\"\" data-side=\"bottom\" data-align=\"center\" tabindex=\"-1\" class=\"{}\">tip</div></div>",
            tooltip_popup_class(TooltipMotion::Scale)
        )
    );

    let fade = dioxus_ssr::render_element(rsx! {
        TooltipPopupFrame {
            content: rsx! { "tip" },
            side: TooltipSide::Top,
            side_offset: 4,
            motion: TooltipMotion::Fade,
        }
    });
    assert!(fade.contains("data-side=\"top\""));
    assert!(fade.contains("data-side-offset=\"4\""));
    assert!(fade.contains("transition-opacity duration-(--motion-duration-fast)"));
    assert!(!fade.contains("scale-[0.96]"));

    let closed = dioxus_ssr::render_element(rsx! {
        TooltipPopupFrame { content: rsx! { "tip" }, open: false }
    });
    assert!(!closed.contains("tip"));
}

#[test]
fn content_transition_frame_renders_settled_keyed_wrapper() {
    let html = dioxus_ssr::render_element(rsx! {
        ContentTransitionFrame { transition_key: "files".to_string(), class: "cls".to_string(), "body" }
    });
    assert_eq!(
        html,
        "<div class=\"cls\" data-transition-key=\"files\" style=\"opacity: 1; transform: none;\">body</div>"
    );
    let bare = dioxus_ssr::render_element(rsx! {
        ContentTransitionFrame { transition_key: "k".to_string(), "body" }
    });
    assert!(!bare.contains("class="));
}

#[test]
fn select_control_state_uses_contract_model() {
    let options = sample_options();
    let groups = sample_groups();
    let empty = select_control_state(&options, &groups, Some(""), "Pick");
    assert_eq!(
        empty.selected_value.as_deref(),
        Some("\0modus-empty-option")
    );
    assert_eq!(empty.label, "None");
    assert!(empty.has_empty_option);
    let grouped = select_control_state(&options, &groups, Some("d"), "Pick");
    assert_eq!(grouped.label, "D");
    let none = select_control_state(&options[1..], &[], Some(""), "Pick");
    assert_eq!(none.selected_value, None);
    assert_eq!(none.label, "Pick");
}

#[component]
fn ClosedSelect() -> Element {
    rsx! {
        SelectControl {
            options: sample_options(),
            groups: sample_groups(),
            value: "b".to_string(),
            aria_label: "Lang".to_string(),
            id: "sel".to_string(),
            name: "lang".to_string(),
            form: "f".to_string(),
            required: true,
            test_id: "tid".to_string(),
            placeholder: "Pick".to_string(),
            on_value_change: move |_value: String| {},
        }
    }
}

#[test]
fn select_control_closed_trigger_matches_base_ui_dom() {
    let mut dom = VirtualDom::new(ClosedSelect);
    dom.rebuild_in_place();
    let html = dioxus_ssr::render(&dom);
    assert!(html.starts_with(&format!(
        "<button type=\"button\" tabindex=\"0\" id=\"sel\" role=\"combobox\" aria-expanded=\"false\" aria-haspopup=\"listbox\" aria-required=\"true\" aria-label=\"Lang\" data-testid=\"tid\" class=\"{SELECT_CONTROL_TRIGGER_CLASS}\"><span>B</span><span aria-hidden=\"true\"><svg"
    )), "{html}");
    assert!(html.contains("tabler-icon tabler-icon-chevron-down shrink-0 text-fg-faint"));
    assert!(html.contains("<input form=\"f\" required=true"), "{html}");
    assert!(html.contains("value=\"b\" name=\"lang\""));
    assert!(!html.contains("role=\"listbox\""));
    assert!(!html.contains("data-popup-open="));
}

#[component]
fn OpenSelect() -> Element {
    rsx! {
        SelectControl {
            options: sample_options(),
            groups: sample_groups(),
            value: "b".to_string(),
            id: "sel".to_string(),
            open: true,
            on_value_change: move |_value: String| {},
        }
    }
}

#[test]
fn select_control_open_list_matches_base_ui_dom() {
    let mut dom = VirtualDom::new(OpenSelect);
    dom.rebuild_in_place();
    let html = dioxus_ssr::render(&dom);
    assert!(
        html.contains("data-popup-open=\"\" data-popup-side=\"bottom\" aria-controls=\"sel-list\""),
        "{html}"
    );
    assert!(html.contains("<span aria-hidden=\"true\" data-popup-open=\"\"><svg"));
    assert!(html.contains(&format!(
        "<div data-open=\"\" data-side=\"bottom\" data-align=\"start\" role=\"presentation\"><div data-open=\"\" data-side=\"bottom\" data-align=\"start\" tabindex=\"-1\" role=\"listbox\" id=\"sel-list\" class=\"{SELECT_CONTROL_POPUP_CLASS}\">"
    )));
    assert!(html.contains(&format!(
        "<div data-selected=\"\" data-highlighted=\"\" data-value=\"b\" role=\"option\" aria-selected=\"true\" tabindex=\"0\" class=\"{SELECT_CONTROL_ITEM_CLASS}\"><div class=\"min-w-0 truncate\">B</div><span class=\"flex justify-center text-fg\"><span data-selected=\"\" aria-hidden=\"true\"><svg"
    )), "{html}");
    assert!(html.contains("tabler-icon tabler-icon-check"));
    assert!(html.contains("data-value=\"\0modus-empty-option\" role=\"option\" aria-selected=\"false\" tabindex=\"-1\""));
    assert!(html.contains("<div lang=\"pt\" class=\"min-w-0 truncate\">A</div>"));
    assert!(html.contains("data-disabled=\"\" data-value=\"c\" role=\"option\" aria-disabled=\"true\" aria-selected=\"false\""));
    assert!(html.contains(&format!(
        "<div role=\"group\" aria-labelledby=\"sel-list-group-0\"><div id=\"sel-list-group-0\" aria-hidden=\"true\" class=\"{SELECT_CONTROL_GROUP_LABEL_CLASS}\">More</div>"
    )));
    assert_eq!(html.matches("tabler-icon-check").count(), 1);
}

#[component]
fn PlaceholderSelect() -> Element {
    rsx! {
        SelectControl {
            options: vec![option("A", "a")],
            value: None,
            placeholder: "Pick".to_string(),
            class: "custom".to_string(),
            disabled: true,
            open: true,
            on_value_change: move |_value: String| {},
        }
    }
}

#[test]
fn select_control_placeholder_and_disabled_state() {
    let mut dom = VirtualDom::new(PlaceholderSelect);
    dom.rebuild_in_place();
    let html = dioxus_ssr::render(&dom);
    assert!(html.starts_with("<button type=\"button\" data-disabled=\"\" data-placeholder=\"\" tabindex=\"-1\" disabled=true role=\"combobox\" aria-expanded=\"false\""), "{html}");
    assert!(html.contains("class=\"custom\""));
    assert!(html.contains("<span data-placeholder=\"\">Pick</span>"));
    assert!(html.contains("<input disabled=true"));
    assert!(html.contains("value=\"\""));
    assert!(
        !html.contains("role=\"listbox\""),
        "disabled selects never open"
    );
}
