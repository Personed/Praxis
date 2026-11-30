use dioxus::prelude::*;

use crate::joined_class;

/// Settled single-lane commit graph marker used by the All commits rows.
///
/// The continuous rail and merge/head geometry are static; virtualization,
/// commit loading, row expansion, and diff IPC remain host-bound.
#[component]
pub fn CommitGraphLane(is_first: bool, is_last: bool, is_head: bool, is_merge: bool) -> Element {
    let node_class = if is_merge {
        "relative z-1 size-[7px] rotate-45 border border-link bg-panel".to_string()
    } else {
        joined_class([
            "relative z-1 rounded-full bg-link",
            if is_head {
                "size-[7px] ring-2 ring-link/25 ring-offset-1 ring-offset-panel"
            } else {
                "size-[6px]"
            },
        ])
    };
    rsx! {
        span {
            "aria-hidden": "true",
            class: "relative flex h-full w-4 shrink-0 items-center justify-center self-stretch",
            if !is_first {
                span { class: "absolute inset-x-0 top-0 bottom-1/2 mx-auto w-px bg-link/55" }
            }
            if !is_last {
                span { class: "absolute inset-x-0 top-1/2 bottom-0 mx-auto w-px bg-link/55" }
            }
            span { class: node_class }
        }
    }
}
