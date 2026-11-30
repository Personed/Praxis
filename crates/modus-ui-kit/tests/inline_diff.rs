use dioxus::prelude::*;
use modus_ui_kit::{InlineDiffRowFrame, InlineDiffToken, InlineDiffTruncatedFrame};

#[test]
fn inline_diff_rows_match_add_delete_context_and_gap() {
    let add = dioxus_ssr::render_element(rsx! {
        InlineDiffRowFrame {
            kind: "add".to_string(),
            text: "new line".to_string(),
            new_line: 8,
        }
    });
    assert!(add.contains("bg-diff-add-bg"));
    assert!(add.contains("bg-diff-add-gutter"));
    assert!(add.contains(">8</span>"));
    assert!(add.contains(">+</span>"));
    assert!(add.contains("new line"));

    let del = dioxus_ssr::render_element(rsx! {
        InlineDiffRowFrame {
            kind: "del".to_string(),
            text: "old line".to_string(),
            old_line: 7,
        }
    });
    assert!(del.contains("bg-diff-del-bg"));
    assert!(del.contains("bg-diff-del-gutter"));
    assert!(del.contains(">7</span>"));
    assert!(del.contains(">-</span>"));

    let context = dioxus_ssr::render_element(rsx! {
        InlineDiffRowFrame {
            kind: "context".to_string(),
            text: "same".to_string(),
            old_line: 3,
            new_line: 4,
        }
    });
    assert!(!context.contains("bg-diff-add-bg"));
    assert!(!context.contains("bg-diff-del-bg"));
    assert!(context.contains(">4</span>"));

    let gap = dioxus_ssr::render_element(rsx! {
        InlineDiffRowFrame {
            kind: "gap".to_string(),
            text: "⋯".to_string(),
        }
    });
    assert!(gap.contains("flex select-none items-center text-fg-faint"));
    assert!(gap.contains("tracking-widest"));
}

#[test]
fn inline_diff_tokens_render_prehighlighted_spans() {
    let html = dioxus_ssr::render_element(rsx! {
        InlineDiffRowFrame {
            kind: "context".to_string(),
            text: "const x".to_string(),
            new_line: 1,
            tokens: vec![
                InlineDiffToken {
                    content: "const".to_string(),
                    color: Some("#ff0000".to_string()),
                },
                InlineDiffToken {
                    content: " x".to_string(),
                    color: None,
                },
            ],
        }
    });
    assert!(html.contains("style=\"color: #ff0000;\""));
    assert!(html.contains(">const</span>"));
    assert!(html.contains("> x</span>"));
}

#[test]
fn inline_diff_truncated_footer_matches_pluralization() {
    let one = dioxus_ssr::render_element(rsx! {
        InlineDiffTruncatedFrame { hidden_line_count: 1 }
    });
    assert!(one.contains("… 1 more line hidden"));
    assert!(one.contains("data-activity-divider"));

    let many = dioxus_ssr::render_element(rsx! {
        InlineDiffTruncatedFrame { hidden_line_count: 40 }
    });
    assert!(many.contains("… 40 more lines hidden"));
}
