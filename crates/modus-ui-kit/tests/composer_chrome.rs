use dioxus::prelude::*;
use modus_ui_contracts::{QueuedPromptItem, queued_prompt_rows};
use modus_ui_kit::{
    ComposerDock, ComposerRail, ComposerRailReviewButton, ContextToken, QueuedPromptStrip,
};
use serde_json::Value;

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/composer/composer-chrome.cases.json"
    ))
    .unwrap()
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&#38;")
        .replace('<', "&#60;")
        .replace('>', "&#62;")
        .replace('"', "&#34;")
        .replace('\'', "&#39;")
}

fn class_attr(fixture: &Value, key: &str) -> String {
    let class = fixture["classes"][key].as_str().unwrap();
    format!("class=\"{}\"", escape(class))
}

fn assert_class(html: &str, fixture: &Value, key: &str) {
    let attr = class_attr(fixture, key);
    assert!(html.contains(&attr), "missing {key}: {attr}\n{html}");
}

#[component]
fn Token(item: Value) -> Element {
    rsx! { ContextToken { item, on_remove: |_| {} } }
}

#[test]
fn context_token_matches_fixture() {
    let fixture = fixture();
    for case in fixture["contextTokenCases"].as_array().unwrap() {
        let html = dioxus_ssr::render_element(rsx! { Token { item: case["item"].clone() } });
        let expected = &case["expected"];
        let name = case["name"].as_str().unwrap();
        assert!(
            html.starts_with(&format!("<span {}", class_attr(&fixture, "contextToken"))),
            "{name}: {html}"
        );
        for key in [
            "tokenContent",
            "tokenIcon",
            "tokenLabel",
            "contextTokenRemove",
            "contextTokenRemoveIcon",
        ] {
            assert_class(&html, &fixture, key);
        }
        let label = escape(expected["label"].as_str().unwrap());
        assert!(
            html.contains(&format!("<span class=\"truncate\">{label}</span>")),
            "{name}: {html}"
        );
        let remove = escape(expected["removeLabel"].as_str().unwrap());
        assert!(html.contains(&format!("aria-label=\"{remove}\"")), "{name}");
        assert!(html.contains(&format!("title=\"{remove}\"")), "{name}");
        assert!(html.contains("type=\"button\""));
        match expected["detail"].as_str() {
            Some(detail) => {
                assert_class(&html, &fixture, "tokenDetail");
                assert!(html.contains(&format!(">{detail}</span>")), "{name}");
            }
            None => assert!(!html.contains("text-fg-muted"), "{name}"),
        }
        match expected["color"].as_str() {
            Some(color) => assert!(
                html.contains(&format!("style=\"color: {color};\"")),
                "{name}: {html}"
            ),
            None => assert!(!html.contains("style="), "{name}"),
        }
    }
}

#[component]
fn Queue(items: Vec<QueuedPromptItem>) -> Element {
    rsx! { QueuedPromptStrip { items, on_remove: |_| {} } }
}

#[test]
fn queued_prompt_strip_matches_fixture() {
    let fixture = fixture();
    for case in fixture["queueCases"].as_array().unwrap() {
        let items: Vec<QueuedPromptItem> = serde_json::from_value(case["items"].clone()).unwrap();
        let html = dioxus_ssr::render_element(rsx! { Queue { items: items.clone() } });
        let Some(rows) = queued_prompt_rows(&items) else {
            assert!(case["expected"].is_null());
            assert_eq!(html, "");
            continue;
        };
        assert!(
            html.starts_with(&format!(
                "<section aria-label=\"Queued messages\" data-slot=\"message-queue\" {}",
                class_attr(&fixture, "queue")
            )),
            "{html}"
        );
        for key in [
            "queueRow",
            "queueReorder",
            "queueReorderIcon",
            "queueReorderGrip",
            "queuePreview",
            "queueActions",
            "queueIconButton",
            "queueTrashIcon",
            "queueMoreIcon",
        ] {
            assert_class(&html, &fixture, key);
        }
        assert_eq!(html.matches("<li ").count(), rows.len());
        let mut cursor = 0;
        for row in rows {
            let preview = format!(
                "{}>{}</p>",
                class_attr(&fixture, "queuePreview"),
                escape(&row.content)
            );
            let at = html[cursor..]
                .find(&preview)
                .unwrap_or_else(|| panic!("order {preview}"))
                + cursor;
            cursor = at;
            let row_html = &html[at..html[at..].find("</li>").unwrap() + at];
            match &row.attachments_label {
                Some(label) => assert!(row_html.contains(&format!(
                    "{}>{label}</span>",
                    class_attr(&fixture, "queueAttachments")
                ))),
                None => assert!(!row_html.contains("text-xs leading-5")),
            }
            for label in [
                &row.remove_label,
                &row.more_actions_label,
                &row.reorder_label,
            ] {
                assert!(
                    html.contains(&format!("aria-label=\"{}\"", escape(label))),
                    "{label}"
                );
            }
        }
        assert!(html.contains("aria-haspopup=\"menu\" aria-expanded=\"false\""));
        assert!(
            html.contains("disabled=true")
                || html.contains("disabled=\"true\"")
                || html.contains("disabled "),
            "{html}"
        );
    }
}

#[test]
fn composer_dock_matches_fixture() {
    let fixture = fixture();
    let html = dioxus_ssr::render_element(rsx! {
        ComposerDock { rails: rsx! { div { "Rail" } }, div { "Prompt" } }
    });
    assert!(html.starts_with(&format!("<div {} data-composer-surface=\"true\" data-testid=\"composer-dock\" data-ui-surface=\"raised\">", class_attr(&fixture, "dock"))), "{html}");
    let rails = format!(
        "<div {}><div {}><div>Rail</div></div></div>",
        class_attr(&fixture, "dockRails"),
        class_attr(&fixture, "dockRailStack")
    );
    assert!(
        html.contains(&format!(
            "{rails}<div {}><div>Prompt</div></div>",
            class_attr(&fixture, "dockInput")
        )),
        "{html}"
    );
    assert!(!html.contains("overflow-"));

    let bare = dioxus_ssr::render_element(rsx! { ComposerDock { div { "Prompt" } } });
    assert!(!bare.contains("composer-dock-rails"));
}

#[component]
fn Rail(expanded: bool, trailing: bool, body: bool) -> Element {
    rsx! {
        ComposerRail {
            label: rsx! { "Changes" },
            expanded,
            on_expanded_change: |_| {},
            trailing: if trailing { Some(rsx! { ComposerRailReviewButton { onclick: |_| {} } }) } else { None },
            children: if body { Some(rsx! { div { "Body" } }) } else { None },
        }
    }
}

#[test]
fn composer_rail_matches_fixture() {
    let fixture = fixture();
    let collapsed =
        dioxus_ssr::render_element(rsx! { Rail { expanded: false, trailing: true, body: true } });
    assert!(
        collapsed.starts_with(&format!(
            "<div {}><div {}><button aria-expanded=\"false\" {} tabindex=\"-1\" type=\"button\">",
            class_attr(&fixture, "rail"),
            class_attr(&fixture, "railRow"),
            class_attr(&fixture, "railToggle")
        )),
        "{collapsed}"
    );
    for key in ["railChevron", "railLabel", "railTrailing", "railReview"] {
        assert_class(&collapsed, &fixture, key);
    }
    assert!(collapsed.contains(">Changes</span>"));
    assert!(collapsed.contains("title=\"Review the diff in the inspector\""));
    assert!(!collapsed.contains("data-open"));
    assert!(!collapsed.contains("data-collapsible-motion"));

    let expanded =
        dioxus_ssr::render_element(rsx! { Rail { expanded: true, trailing: false, body: true } });
    assert!(expanded.contains("aria-expanded=\"true\""));
    assert!(expanded.contains("data-open=\"\""), "{expanded}");
    assert!(!expanded.contains("railTrailing") && !expanded.contains("bg-chip"));
    assert!(expanded.contains(&format!("<div {} data-collapsible-motion=\"true\" style=\"transform-origin: top;\"><div><div {}><div>Body</div></div></div></div>", class_attr(&fixture, "railCollapsible"), class_attr(&fixture, "railBody"))), "{expanded}");

    let bodyless =
        dioxus_ssr::render_element(rsx! { Rail { expanded: true, trailing: false, body: false } });
    assert!(!bodyless.contains("data-collapsible-motion"));
}
