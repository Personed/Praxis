use dioxus::prelude::*;
use modus_ui_kit::CommitGraphLane;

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
