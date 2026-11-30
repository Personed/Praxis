use dioxus::prelude::*;
use modus_ui_kit::{
    DiffActionErrorFrame, DiffChangesEmptyFrame, DiffMergeWarningFrame, DiffRepositoryEmptyFrame,
};

#[test]
fn diff_action_error_matches_dismissible_banner() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffActionErrorFrame {
            message: "git stage failed".to_string(),
        }
    });
    assert!(html.contains("mb-1.5 flex w-full items-start gap-2 rounded-lg bg-danger/8"));
    assert!(html.contains(r#"title="Dismiss""#));
    assert!(html.contains("tabler-icon-alert-triangle"));
    assert!(html.contains("git stage failed"));
}

#[test]
fn diff_merge_warning_matches_static_banner() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffMergeWarningFrame {
            detail: ": a.ts, b.ts. Commit or abort before applying another worktree.".to_string(),
        }
    });
    assert!(html.contains("mb-1.5 flex items-start gap-2 rounded-lg bg-danger/8"));
    assert!(html.contains("Merge in progress: a.ts, b.ts"));
    assert!(html.contains("tabler-icon-alert-triangle"));
}

#[test]
fn diff_repository_empty_matches_initialize_hero() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffRepositoryEmptyFrame { initializing: false }
    });
    assert!(html.contains("min-h-[360px]"));
    assert!(html.contains("Use Git to track changes"));
    assert!(html.contains("Initialize Repository"));
    assert!(html.contains("tabler-icon-git-branch"));
    assert!(!html.contains("disabled=\"\""));

    let busy = dioxus_ssr::render_element(rsx! {
        DiffRepositoryEmptyFrame { initializing: true }
    });
    assert!(busy.contains("Initializing..."));
    assert!(busy.contains("disabled"));
}

#[test]
fn diff_changes_empty_matches_scope_hero() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffChangesEmptyFrame {
            hint: "No Unstaged changes in workspace".to_string(),
            class: "min-h-[220px]".to_string(),
        }
    });
    assert!(html.contains("min-h-[220px]"));
    assert!(html.contains("No Unstaged changes in workspace"));
    assert!(html.contains("tabler-icon-file-diff"));
}
