//! Controlled Dioxus rows for the inline edit/write diff view.
//!
//! Syntax highlighting, grammar loading, theme selection, clipboard behavior,
//! virtualization, and tool-card interaction remain host-owned. The row accepts
//! optional pre-tokenized spans and otherwise renders plain text.

use dioxus::prelude::*;

/// One pre-highlighted text span. `color` is a CSS color supplied by the host
/// highlighter; the row owns only span/style markup.
#[derive(Clone, Debug, PartialEq)]
pub struct InlineDiffToken {
    pub content: String,
    pub color: Option<String>,
}

/// One settled inline diff row (`add`, `del`, `context`, or `gap`).
#[component]
pub fn InlineDiffRowFrame(
    kind: String,
    text: String,
    old_line: Option<u32>,
    new_line: Option<u32>,
    tokens: Option<Vec<InlineDiffToken>>,
) -> Element {
    if kind == "gap" {
        return rsx! {
            div { class: "flex select-none items-center text-fg-faint",
                span { class: "w-10 shrink-0" }
                span { class: "w-4 shrink-0" }
                span { class: "px-2 py-0.5 text-2xs tracking-widest", "{text}" }
            }
        };
    }

    let is_add = kind == "add";
    let is_del = kind == "del";
    let row_class = crate::joined_class([
        "flex items-stretch",
        if is_add { "bg-diff-add-bg" } else { "" },
        if is_del { "bg-diff-del-bg" } else { "" },
    ]);
    let number_class = crate::joined_class([
        "w-10 shrink-0 select-none px-2 text-right text-fg-muted tabular-nums",
        if is_add { "bg-diff-add-gutter" } else { "" },
        if is_del { "bg-diff-del-gutter" } else { "" },
    ]);
    let sign_class = crate::joined_class([
        "w-4 shrink-0 select-none text-center",
        if is_add {
            "bg-diff-add-gutter text-success"
        } else {
            ""
        },
        if is_del {
            "bg-diff-del-gutter text-danger"
        } else {
            ""
        },
    ]);
    let number = new_line
        .or(old_line)
        .map(|line| line.to_string())
        .unwrap_or_default();
    let sign = if is_add {
        "+"
    } else if is_del {
        "-"
    } else {
        ""
    };

    rsx! {
        div { class: row_class,
            span { class: number_class, "{number}" }
            span { class: sign_class, "{sign}" }
            span { class: "whitespace-pre px-2 py-0.5",
                if text.is_empty() {
                    span { " " }
                } else if let Some(tokens) = tokens.filter(|tokens| !tokens.is_empty()) {
                    for token in tokens {
                        span {
                            style: token.color.map(|color| format!("color: {color};")),
                            "{token.content}"
                        }
                    }
                } else {
                    span { class: "text-fg-subtle", "{text}" }
                }
            }
        }
    }
}

/// Footer shown when line output was capped.
#[component]
pub fn InlineDiffTruncatedFrame(hidden_line_count: u32) -> Element {
    let plural = if hidden_line_count == 1 { "" } else { "s" };
    rsx! {
        div {
            class: "border-hairline-soft border-t px-3 py-1.5 text-2xs text-fg-muted",
            "data-activity-divider": "",
            "… {hidden_line_count} more line{plural} hidden"
        }
    }
}
