use dioxus::prelude::*;
use modus_ui_kit::{CommitGraphLane, CommitRowHeaderFrame};

#[test]
fn commit_graph_lane_matches_settled_states() {
    let middle_head = dioxus_ssr::render_element(rsx! {
        CommitGraphLane {
            is_first: false,
            is_last: false,
            is_head: true,
            is_merge: false,
        }
    });
    assert!(middle_head.contains(r#"aria-hidden="true""#));
    assert!(
        middle_head
            .contains("relative flex h-full w-4 shrink-0 items-center justify-center self-stretch")
    );
    assert_eq!(middle_head.matches("bg-link/55").count(), 2);
    assert!(middle_head.contains("size-[7px] ring-2 ring-link/25 ring-offset-1 ring-offset-panel"));

    let first_last_merge = dioxus_ssr::render_element(rsx! {
        CommitGraphLane {
            is_first: true,
            is_last: true,
            is_head: false,
            is_merge: true,
        }
    });
    assert!(!first_last_merge.contains("bg-link/55"));
    assert!(first_last_merge.contains("size-[7px] rotate-45 border border-link bg-panel"));

    let plain = dioxus_ssr::render_element(rsx! {
        CommitGraphLane {
            is_first: true,
            is_last: false,
            is_head: false,
            is_merge: false,
        }
    });
    assert_eq!(plain.matches("bg-link/55").count(), 1);
    assert!(plain.contains("size-[6px]"));
    assert!(!plain.contains("ring-2"));
}

#[test]
fn commit_row_header_frame_matches_react_header_states() {
    let head = dioxus_ssr::render_element(rsx! {
        CommitRowHeaderFrame {
            subject: "Implement feature".to_string(),
            author: "Ada".to_string(),
            title: "Implement feature\nAda · 2h ago · abc1234".to_string(),
            expanded: true,
            is_first: false,
            is_last: false,
            is_head: true,
            is_merge: false,
            branch: "main".to_string(),
            has_remote: true,
        }
    });
    assert!(head.contains("title=\"Implement feature"));
    assert!(head.contains("abc1234\""));
    assert!(head.contains(
        "group flex h-8 w-full items-center gap-2 px-3 text-left transition-colors bg-active"
    ));
    assert!(head.contains(">Implement feature</span>"));
    assert!(head.contains(">Ada</span>"));
    assert!(head.contains("inline-flex items-center gap-0.5 rounded-sm bg-link/12"));
    assert!(head.contains("tabler-icon-git-branch"));
    assert!(head.contains("tabler-icon-cloud text-fg-subtle"));
    assert!(head.contains("opacity-100"));
    assert!(head.contains("tabler-icon-chevron-down"));
    assert!(!head.contains("bg-hover px-1 py-px font-mono"));

    let tagged = dioxus_ssr::render_element(rsx! {
        CommitRowHeaderFrame {
            subject: "Release".to_string(),
            author: "Ada".to_string(),
            title: "Release".to_string(),
            expanded: false,
            is_first: true,
            is_last: true,
            is_head: false,
            is_merge: true,
            has_remote: false,
            first_tag: "v1.0".to_string(),
        }
    });
    assert!(tagged.contains("hover:bg-hover"));
    assert!(!tagged.contains("tabler-icon-git-branch"));
    assert!(tagged.contains(">v1.0</span>"));
    assert!(tagged.contains("opacity-0 group-hover:opacity-100"));
    assert!(tagged.contains("tabler-icon-chevron-right"));
    assert!(tagged.contains("rotate-45 border border-link bg-panel"));
}
