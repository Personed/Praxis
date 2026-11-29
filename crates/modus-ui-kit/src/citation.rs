use dioxus::prelude::*;

use crate::joined_class;

fn citation_body(index: Option<u32>, label: Option<String>) -> Element {
    rsx! {
        if let Some(index) = index {
            span { class: "rr-cite__index", "{index}" }
        }
        if let Some(label) = label {
            span { class: "rr-cite__source", "{label}" }
        }
    }
}

/// Inline citation chip matching `Citation` semantics.
///
/// Link navigation and markdown placement stay host concerns; this primitive
/// owns the static/link distinction, label fallback, index, and `rr-cite` classes.
#[component]
pub fn Citation(
    index: Option<u32>,
    source: Option<String>,
    title: Option<String>,
    href: Option<String>,
    class: Option<String>,
) -> Element {
    let label = title.or(source);
    let class_name = joined_class([
        "rr-cite",
        if href.is_none() {
            "rr-cite--static"
        } else {
            ""
        },
        class.as_deref().unwrap_or(""),
    ]);
    if let Some(href) = href {
        rsx! {
            a { class: class_name, href,
                {citation_body(index, label)}
            }
        }
    } else {
        rsx! {
            span { class: class_name,
                {citation_body(index, label)}
            }
        }
    }
}
