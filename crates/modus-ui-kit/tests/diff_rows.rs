use dioxus::prelude::*;
use modus_ui_kit::{DiffChangeMetaFrame, DiffTreeDirRowFrame};

#[test]
fn diff_tree_dir_row_matches_react_row() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffTreeDirRowFrame {
            name: "src".to_string(),
            depth: 2,
            collapsed: false,
        }
    });
    assert!(html.contains("group flex h-10 w-full items-center gap-2 pr-3"));
    assert!(html.contains("padding-left: 44px"));
    assert!(html.contains("tabler-icon-chevron-down"));
    assert!(html.contains("tabler-icon-folder-open toolbar-icon shrink-0"));
    assert!(html.contains(">src</span>"));

    let collapsed = dioxus_ssr::render_element(rsx! {
        DiffTreeDirRowFrame {
            name: "crates".to_string(),
            depth: 0,
            collapsed: true,
        }
    });
    assert!(collapsed.contains("padding-left: 12px"));
    assert!(collapsed.contains("tabler-icon-chevron-right"));
}

#[test]
fn diff_change_meta_matches_badge_and_stats() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffChangeMetaFrame {
            badge: "new".to_string(),
            added: 12,
            removed: 3,
        }
    });
    assert!(html.contains("flex shrink-0 items-center gap-1.5"));
    assert!(html.contains(">New</span>"));
    assert!(html.contains(">+12</span>"));
    assert!(html.contains(">-3</span>"));

    let renamed = dioxus_ssr::render_element(rsx! {
        DiffChangeMetaFrame {
            badge: "renamed".to_string(),
        }
    });
    assert!(renamed.contains(">Renamed</span>"));
    assert!(!renamed.contains("font-mono text-xs"));

    let deleted = dioxus_ssr::render_element(rsx! {
        DiffChangeMetaFrame {
            badge: "deleted".to_string(),
            removed: 8,
        }
    });
    assert!(deleted.contains("text-danger\">Deleted</span>"));
    assert!(deleted.contains(">-8</span>"));
    assert!(!deleted.contains(">+"));
}
