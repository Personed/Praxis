use dioxus::prelude::*;
use modus_ui_kit::{
    AISuggestion, AISuggestions, Bubble, BubbleContent, BubbleGroup, BubbleReactions,
    BubbleReactionsSide, BubbleVariant, ConversationMessage, Message, MessageAlign, MessageAvatar,
    MessageContent, MessageFooter, MessageGroup, MessageHeader, ai_suggestion_stagger_delays_ms,
};

const START_BUBBLE: &str = "class=\"group/bubble relative flex min-w-0 flex-col gap-1 group-data-[align=end]/message:self-end data-[align=end]:self-end data-[variant=ghost]:max-w-full *:data-[slot=bubble-content]:bg-muted [&#38;&#62;[data-slot=bubble-content]:is(button,a):hover]:bg-[color-mix(in_oklch,var(--muted),var(--foreground)_5%)] w-full max-w-full\"";
const END_BUBBLE: &str = "class=\"group/bubble relative flex min-w-0 flex-col gap-1 group-data-[align=end]/message:self-end data-[align=end]:self-end data-[variant=ghost]:max-w-full *:data-[slot=bubble-content]:bg-primary *:data-[slot=bubble-content]:text-primary-foreground [&#38;&#62;[data-slot=bubble-content]:is(button,a):hover]:bg-primary/80 w-full max-w-full\"";
const CONVERSATION_CONTENT: &str = "class=\"max-w-full min-w-0 rounded-xl border border-transparent px-3 py-2 text-sm leading-relaxed wrap-break-word group-data-[align=end]/bubble:self-end [button]:text-left [button,a]:transition-colors [button,a]:outline-none [button,a]:focus-visible:border-ring [button,a]:focus-visible:ring-3 [button,a]:focus-visible:ring-ring/50 w-full overflow-visible\"";

fn position(html: &str, needle: &str) -> usize {
    html.find(needle)
        .unwrap_or_else(|| panic!("missing {needle} in {html}"))
}

#[test]
fn incoming_message_renders_author_time_and_muted_bubble() {
    let html = dioxus_ssr::render_element(rsx! {
        ConversationMessage {
            author: "Modus".to_string(),
            time: "09:38".to_string(),
            class: "chat-message-bubble",
            "data-message-role": "assistant",
            "Hello"
        }
    });
    assert!(html.starts_with("<div data-slot=\"message\" data-align=\"start\""));
    assert!(html.contains("group/message relative flex w-full min-w-0 gap-2 text-sm data-[align=end]:flex-row-reverse chat-message-bubble"));
    assert!(html.contains("data-message-role=\"assistant\""));
    assert!(html.contains("data-slot=\"message-content\""));
    assert!(html.contains("data-slot=\"message-header\""));
    assert!(html.contains("group-has-data-[variant=ghost]/message:px-0 gap-1.5"));
    assert!(html.contains("<span aria-hidden=\"true\" class=\"bg-muted-foreground/40 size-1 shrink-0 rounded-full\"></span>"));
    assert!(html.contains("<span class=\"tabular-nums\">09:38</span>"));
    assert!(html.contains("data-slot=\"bubble\" data-variant=\"muted\" data-align=\"start\""));
    assert!(html.contains(START_BUBBLE), "{html}");
    assert!(html.contains(CONVERSATION_CONTENT), "{html}");
    assert!(html.contains(">Hello</div>"));
    assert!(!html.contains("message-footer"));
    assert!(position(&html, "Modus") < position(&html, "09:38"));
    assert!(position(&html, "09:38") < position(&html, "Hello"));
}

#[test]
fn status_replaces_time_and_header_requires_author() {
    let streaming = dioxus_ssr::render_element(rsx! {
        ConversationMessage {
            author: "Agent".to_string(),
            time: "09:40".to_string(),
            status: rsx! { span { role: "status", "Writing" } },
            "Draft"
        }
    });
    assert!(streaming.contains("<span role=\"status\">Writing</span>"));
    assert!(!streaming.contains("09:40"));
    assert!(streaming.contains("aria-hidden=\"true\""));

    let bare_author = dioxus_ssr::render_element(rsx! {
        ConversationMessage { author: "Agent".to_string(), time: "".to_string(), "Body" }
    });
    assert!(bare_author.contains(">Agent</div>"));
    assert!(!bare_author.contains("aria-hidden"));
    assert!(!bare_author.contains("tabular-nums"));

    let anonymous = dioxus_ssr::render_element(rsx! {
        ConversationMessage { time: "09:41".to_string(), "Body" }
    });
    assert!(!anonymous.contains("message-header"));
    assert!(!anonymous.contains("09:41"));
}

#[component]
fn EditableOutgoing() -> Element {
    rsx! {
        ConversationMessage {
            align: MessageAlign::End,
            footer: rsx! { span { class: "tabular-nums", "09:41" } },
            bubble_role: "button".to_string(),
            bubble_tabindex: 0,
            bubble_label: "Edit message".to_string(),
            on_bubble_click: |_| {},
            on_bubble_keydown: |_| {},
            "Fixed"
        }
    }
}

#[test]
fn outgoing_message_aligns_end_with_footer_and_bubble_props() {
    let html = dioxus_ssr::render_element(rsx! { EditableOutgoing {} });
    assert!(html.starts_with("<div data-slot=\"message\" data-align=\"end\""));
    assert!(html.contains("data-slot=\"bubble\" data-variant=\"default\" data-align=\"end\""));
    assert!(html.contains(END_BUBBLE), "{html}");
    assert!(html.contains("role=\"button\""));
    assert!(html.contains("tabindex=\"0\""), "{html}");
    assert!(html.contains("aria-label=\"Edit message\""));
    assert!(html.contains("data-slot=\"message-footer\""));
    assert!(html.contains(
        "group-data-[align=end]/message:self-end group-data-[align=end]/message:justify-end"
    ));
    assert!(position(&html, "Fixed") < position(&html, "09:41"));

    let read_only = dioxus_ssr::render_element(rsx! {
        ConversationMessage { align: MessageAlign::End, "Fixed" }
    });
    assert!(!read_only.contains("role="));
    assert!(!read_only.contains("tabindex"));
    assert!(!read_only.contains("aria-label"));
}

#[test]
fn message_primitives_preserve_slots_and_attribute_spread() {
    let html = dioxus_ssr::render_element(rsx! {
        MessageGroup { id: "group",
            Message { align: MessageAlign::End, class: "extra", "data-test": "row",
                MessageAvatar { "A" }
                MessageContent {
                    MessageHeader { "Emma" }
                    BubbleGroup {
                        Bubble { variant: BubbleVariant::Ghost, align: MessageAlign::End,
                            BubbleContent { role: "note", "Body" }
                            BubbleReactions { side: BubbleReactionsSide::Top, align: MessageAlign::Start, "+1" }
                        }
                    }
                    MessageFooter { "Read" }
                }
            }
        }
    });
    for slot in [
        "message-group",
        "message",
        "message-avatar",
        "message-content",
        "message-header",
        "bubble-group",
        "bubble",
        "bubble-content",
        "bubble-reactions",
        "message-footer",
    ] {
        assert!(html.contains(&format!("data-slot=\"{slot}\"")), "{slot}");
    }
    assert!(html.contains("id=\"group\""));
    assert!(html.contains("data-[align=end]:flex-row-reverse extra"));
    assert!(html.contains("data-test=\"row\""));
    assert!(html.contains("data-variant=\"ghost\" data-align=\"end\""));
    assert!(html.contains("w-fit max-w-[80%]"));
    assert!(html.contains("border-none *:data-[slot=bubble-content]:rounded-none"));
    assert!(html.contains("role=\"note\""));
    assert!(html.contains("data-align=\"start\" data-side=\"top\""));
    assert!(html.contains("top-0 -translate-y-3/4 left-3"));
    assert!(html.contains("group-has-data-[slot=message-footer]/message:-translate-y-8"));

    let defaults = dioxus_ssr::render_element(rsx! {
        Bubble { BubbleReactions { "+1" } }
    });
    assert!(defaults.contains("data-variant=\"default\" data-align=\"start\""));
    assert!(defaults.contains("data-align=\"end\" data-side=\"bottom\""));
    assert!(defaults.contains("bottom-0 translate-y-3/4 right-3"));
}

fn suggestions() -> Vec<AISuggestion> {
    vec![
        AISuggestion::new("a", "Explain"),
        AISuggestion::new("b", "Refactor"),
        AISuggestion::new("c", "Test"),
        AISuggestion::new("d", "Review"),
    ]
}

#[component]
fn SelectableSuggestions() -> Element {
    rsx! {
        AISuggestions {
            label: "Follow-ups".to_string(),
            class: "mt-2",
            suggestions: suggestions(),
            on_select: |_| {},
        }
    }
}

#[test]
fn suggestions_render_label_chips_and_centre_out_stagger() {
    let html = dioxus_ssr::render_element(rsx! { SelectableSuggestions {} });
    assert!(html.contains("class=\"flex w-full flex-col gap-2 mt-2\""));
    assert!(html.contains("data-motion=\"animated\""));
    assert!(html.contains(
        "<p class=\"text-muted-foreground text-xs uppercase tracking-wide\">Follow-ups</p>"
    ));
    assert!(html.contains("<ul class=\"flex list-none flex-wrap gap-2\">"));
    assert_eq!(html.matches("<li").count(), 4);
    assert_eq!(html.matches("type=\"button\"").count(), 4);
    assert!(html.contains("data-suggestion-id=\"a\" data-stagger-delay-ms=\"67.5\""));
    assert!(html.contains("data-suggestion-id=\"b\" data-stagger-delay-ms=\"22.5\""));
    assert!(html.contains("data-suggestion-id=\"c\" data-stagger-delay-ms=\"22.5\""));
    assert!(html.contains("data-suggestion-id=\"d\" data-stagger-delay-ms=\"67.5\""));
    assert!(html.contains("cursor-pointer rounded-full border border-border bg-background"));
    assert!(position(&html, "Explain") < position(&html, "Review"));
}

#[test]
fn suggestions_reduced_motion_renders_static_frame_without_stagger() {
    let html = dioxus_ssr::render_element(rsx! {
        AISuggestions { suggestions: suggestions(), reduced_motion: true }
    });
    assert!(html.contains("data-motion=\"static\""));
    assert!(!html.contains("data-stagger-delay-ms"));
    assert!(!html.contains("<p"));
    assert_eq!(html.matches("<button").count(), 4);

    let empty = dioxus_ssr::render_element(rsx! {
        AISuggestions { suggestions: Vec::new(), label: "".to_string() }
    });
    assert!(empty.contains("<ul class=\"flex list-none flex-wrap gap-2\"></ul>"));
    assert!(!empty.contains("<p"));
}

#[test]
fn stagger_delays_follow_shared_centre_out_contract() {
    assert_eq!(ai_suggestion_stagger_delays_ms(0), Vec::<f64>::new());
    assert_eq!(ai_suggestion_stagger_delays_ms(1), vec![0.0]);
    assert_eq!(ai_suggestion_stagger_delays_ms(3), vec![45.0, 0.0, 45.0]);
}
