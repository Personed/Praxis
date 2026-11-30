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
    assert!(html.contains("padding-left: 44px;"));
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
    assert!(collapsed.contains("padding-left: 12px;"));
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

#[test]
fn diff_file_row_header_matches_settled_states() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::DiffFileRowHeaderFrame {
            dir: "src/features/".to_string(),
            name: "DiffPanel.tsx".to_string(),
            display_full: true,
            depth: 1,
            expanded: true,
            opening: false,
            badge: "copied".to_string(),
            added: 4,
            removed: 2,
            show_stage: true,
            show_unstage: false,
            show_discard: true,
            untracked: false,
        }
    });
    assert!(html.contains("group/row flex h-10 w-full items-center gap-2 pr-3"));
    assert!(html.contains("bg-active text-fg"));
    assert!(html.contains("padding-left: 28px;"));
    assert!(html.contains("tabler-icon-chevron-down"));
    assert!(html.contains("tabler-icon-file-diff toolbar-icon shrink-0"));
    assert!(html.contains(">src/features/</span>"));
    assert!(html.contains(">DiffPanel.tsx</span>"));
    assert!(html.contains(">Copied</span>"));
    assert!(html.contains(">+4</span>"));
    assert!(html.contains(">-2</span>"));
    assert!(html.contains(r#"aria-label="Copy path""#));
    assert!(html.contains(r#"aria-label="Stage file""#));
    assert!(!html.contains(r#"aria-label="Unstage file""#));
    assert!(html.contains(r#"aria-label="Discard changes""#));
    assert!(!html.contains("disabled=\"\""));

    let opening = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::DiffFileRowHeaderFrame {
            name: "new.ts".to_string(),
            display_full: false,
            depth: 0,
            expanded: false,
            opening: true,
            badge: "new".to_string(),
            icon_url: "file:///icon.svg".to_string(),
            show_stage: false,
            show_unstage: true,
            show_discard: true,
            untracked: true,
        }
    });
    assert!(opening.contains("tabler-icon-loader-2 animate-spin"));
    assert!(!opening.contains("tabler-icon-file-diff"));
    assert!(opening.contains(r#"src="file:///icon.svg""#));
    assert!(opening.contains(r#"draggable="false""#));
    assert!(opening.contains(">new.ts</span>"));
    assert!(opening.contains(">New</span>"));
    assert!(opening.contains(r#"aria-label="Unstage file""#));
    assert!(opening.contains("disabled:cursor-not-allowed disabled:opacity-30\" disabled"));
}
