use dioxus::prelude::*;
use modus_ui_kit::{DiffToolActionsFrame, DiffToolDeltaFrame, DiffToolHeaderFrame};

#[test]
fn diff_tool_delta_matches_static_totals() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffToolDeltaFrame { added: 4, removed: 2 }
    });
    assert!(html.contains("font-mono text-xs tabular-nums"));
    assert!(html.contains(">+4</span>"));
    assert!(html.contains(">-2</span>"));
}

#[test]
fn diff_tool_header_matches_done_and_running_states() {
    let done = dioxus_ssr::render_element(rsx! {
        DiffToolHeaderFrame {
            icon_url: "file:///rust.svg".to_string(),
            title: "src/main.rs".to_string(),
            file_name: "main.rs".to_string(),
            done_verb: "Edited".to_string(),
            running: false,
            is_error: false,
            can_open: true,
            added: 3,
            removed: 1,
        }
    });
    assert!(done.contains(r#"title="src/main.rs""#));
    assert!(done.contains(r#"src="file:///rust.svg""#));
    assert!(done.contains(">Edited</span>"));
    assert!(done.contains(">main.rs</span>"));
    assert!(done.contains(">+3</span>"));

    let running = dioxus_ssr::render_element(rsx! {
        DiffToolHeaderFrame {
            title: "new.rs".to_string(),
            file_name: "new.rs".to_string(),
            done_verb: "Created".to_string(),
            progress_label: "creating new.rs".to_string(),
            running: true,
            is_error: false,
            can_open: false,
        }
    });
    assert!(running.contains("working-text"));
    assert!(running.contains("creating new.rs"));
    assert!(running.contains("disabled"));

    let failed = dioxus_ssr::render_element(rsx! {
        DiffToolHeaderFrame {
            title: "main.rs".to_string(),
            file_name: "main.rs".to_string(),
            done_verb: "Edited".to_string(),
            running: false,
            is_error: true,
            can_open: true,
            added: 3,
        }
    });
    assert!(failed.contains(">failed</span>"));
    assert!(!failed.contains(">+3</span>"));
}

#[test]
fn diff_tool_actions_match_copy_expand_states() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffToolActionsFrame {
            expanded: true,
            copied: true,
        }
    });
    assert!(html.contains(r#"aria-label="Copied""#));
    assert!(html.contains(r#"aria-label="Collapse diff""#));
    assert!(html.contains(r#"aria-expanded="true""#));
    assert!(html.contains("tabler-icon-copy"));
    assert!(html.contains("tabler-icon-chevron-right"));
}
