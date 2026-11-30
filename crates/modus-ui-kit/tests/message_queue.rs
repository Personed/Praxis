use dioxus::prelude::*;
use modus_ui_contracts::{QueuedMessage, message_queue_rows};
use modus_ui_kit::{MessageAlign, MessageQueue, MessageWithHeader};
use serde_json::Value;

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/composer/message-queue.cases.json"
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

/// Decodes the entity spellings React (`&amp;`) and Dioxus (`&#38;`) use.
fn decode(html: &str) -> String {
    html.replace("&#60;", "<")
        .replace("&#62;", ">")
        .replace("&#34;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#x27;", "'")
        .replace("&#38;", "&")
        .replace("&amp;", "&")
}

fn class_attr(fixture: &Value, key: &str) -> String {
    format!(
        "class=\"{}\"",
        escape(fixture["classes"][key].as_str().unwrap())
    )
}

#[component]
fn Queue(items: Vec<QueuedMessage>, interactive: bool) -> Element {
    if interactive {
        rsx! {
            MessageQueue { items, on_remove: |_| {}, on_send_now: |_| {}, on_reorder: |_| {} }
        }
    } else {
        rsx! { MessageQueue { items } }
    }
}

#[test]
fn message_queue_matches_fixture() {
    let fixture = fixture();
    for case in fixture["rowCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let items: Vec<QueuedMessage> = serde_json::from_value(case["items"].clone()).unwrap();
        let html =
            dioxus_ssr::render_element(rsx! { Queue { items: items.clone(), interactive: true } });
        assert!(
            html.starts_with("<section aria-label=\"Queued messages\" data-slot=\"message-queue\""),
            "{name}: {html}"
        );
        let rows = message_queue_rows(&items);
        if rows.is_empty() {
            assert!(
                html.contains(&class_attr(&fixture, "empty")),
                "{name}: {html}"
            );
            assert!(
                html.contains(fixture["emptyLabel"].as_str().unwrap()),
                "{name}"
            );
            assert!(!html.contains("<li"), "{name}: {html}");
            continue;
        }
        assert!(!html.contains(&class_attr(&fixture, "empty")), "{name}");
        for key in [
            "sendNowButton",
            "sendNowIcon",
            "reorderIconEnabled",
            "reorderGripEnabled",
        ] {
            assert!(
                html.contains(&class_attr(&fixture, key)),
                "{name} missing {key}: {html}"
            );
        }
        assert_eq!(html.matches("<li").count(), rows.len(), "{name}");
        for (row, expected) in rows.iter().zip(case["expected"].as_array().unwrap()) {
            for key in ["removeLabel", "reorderLabel", "moreActionsLabel"] {
                let label = escape(expected[key].as_str().unwrap());
                assert!(
                    html.contains(&format!("aria-label=\"{label}\"")),
                    "{name}: {label}"
                );
            }
            assert!(
                html.contains(&escape(expected["sendLabel"].as_str().unwrap())),
                "{name}"
            );
            if let Some(label) = expected["attachmentsLabel"].as_str() {
                assert!(
                    html.contains(&format!(">{label}</span>")),
                    "{name}: {label}"
                );
            }
            assert_eq!(
                row.sending,
                expected["sending"].as_bool().unwrap(),
                "{name}"
            );
        }
        let sending = rows.iter().filter(|row| row.sending).count();
        assert_eq!(
            html.matches("data-disabled").count(),
            sending,
            "{name}: {html}"
        );
        assert!(
            !html.contains("disabled=true title=\"Drag"),
            "{name}: {html}"
        );
    }
}

#[test]
fn message_queue_without_handlers_disables_reorder_and_hides_send() {
    let fixture = fixture();
    let items: Vec<QueuedMessage> =
        serde_json::from_value(fixture["rowCases"][1]["items"].clone()).unwrap();
    let html = dioxus_ssr::render_element(rsx! { Queue { items, interactive: false } });
    assert!(
        !html.contains("Enviar agora") && !html.contains("Enviando"),
        "{html}"
    );
    assert!(
        !html.contains(&class_attr(&fixture, "reorderIconEnabled")),
        "{html}"
    );
    assert!(
        !html.contains(&class_attr(&fixture, "reorderGripEnabled")),
        "{html}"
    );
    assert!(html.contains("disabled"), "{html}");
}

#[component]
fn WithHeader(case: Value) -> Element {
    let props = &case["props"];
    let align = match props["align"].as_str() {
        Some("end") => Some(MessageAlign::End),
        Some(_) => Some(MessageAlign::Start),
        None => None,
    };
    let footer = props["footer"]
        .as_str()
        .map(|footer| rsx! { span { "{footer}" } });
    rsx! {
        MessageWithHeader {
            author: props["author"].as_str().unwrap().to_string(),
            align,
            time: props["time"].as_str().map(str::to_string),
            footer,
            id: props["id"].as_str().map(str::to_string),
            {case["children"].as_str().unwrap()}
        }
    }
}

#[test]
fn message_with_header_matches_fixture() {
    for case in fixture()["withHeaderCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let html = dioxus_ssr::render_element(rsx! { WithHeader { case: case.clone() } });
        assert_eq!(
            decode(&html),
            decode(case["html"].as_str().unwrap()),
            "{name}"
        );
    }
}
