use dioxus::prelude::*;
use modus_ui_contracts::{FileTreeListState, files_search_text};
use modus_ui_kit::{
    FileBreadcrumb, FileTreeMessage, FileTreeRow, FileViewerCentered, FileViewerEmpty,
    KeptDraftNotice, UnsavedChangesDialogFrame,
};

#[test]
fn unsaved_changes_dialog_frame_matches_react_surface() {
    let closed = dioxus_ssr::render_element(rsx! {
        UnsavedChangesDialogFrame { open: false, file_name: "a.ts".to_string() }
    });
    assert!(!closed.contains("alertdialog"));

    let html = dioxus_ssr::render_element(rsx! {
        UnsavedChangesDialogFrame { open: true, file_name: "a.ts".to_string() }
    });
    assert!(html.contains(r#"role="presentation""#));
    assert!(html.contains("fixed inset-0 z-50 bg-black/50"));
    assert!(html.contains(r#"role="alertdialog""#));
    assert!(html.contains(r#"data-unsaved-dialog="""#));
    assert!(html.contains(r#"tabindex="-1""#));
    assert!(html.contains(r#"aria-labelledby="unsaved-changes-title""#));
    assert!(html.contains(r#"aria-describedby="unsaved-changes-description""#));
    assert!(html.contains("w-[min(400px,calc(100vw-2rem))] origin-center overflow-hidden popup-chrome px-4 pt-3.5 pb-3"));
    assert!(html.contains(r#"<h2 id="unsaved-changes-title" class="font-medium text-fg text-sm">Save changes to a.ts?</h2>"#));
    assert!(html.contains("mt-1 text-fg-muted text-xs leading-relaxed"));
    assert!(!html.contains(r#"role="alert""#));
    assert_eq!(
        html.matches("disabled").count(),
        html.matches("disabled:opacity-50").count()
    );
    let cancel = html.find(">Cancel</button>").expect("cancel");
    let discard = html.find(">Discard</button>").expect("discard");
    let save = html.find(">Save</button>").expect("save");
    assert!(cancel < discard && discard < save);
    assert!(html.contains("disabled:opacity-50 text-fg-muted hover:bg-hover hover:text-fg"));
    assert!(html.contains("disabled:opacity-50 text-danger hover:bg-danger/8"));
    assert!(html.contains("disabled:opacity-50 bg-accent text-on-accent hover:opacity-90"));
}

#[test]
fn unsaved_changes_dialog_frame_shows_error_busy_and_locale() {
    let html = dioxus_ssr::render_element(rsx! {
        UnsavedChangesDialogFrame {
            open: true,
            file_name: "b.md".to_string(),
            error: "disk full".to_string(),
            busy: true,
            locale: "pt-BR".to_string(),
            id_prefix: "switch".to_string(),
        }
    });
    let title = files_search_text(
        "files.dialogTitle",
        Some("pt-BR"),
        Some(&serde_json::json!({ "name": "b.md" })),
    );
    let failed = files_search_text(
        "files.saveFailed",
        Some("pt-BR"),
        Some(&serde_json::json!({ "message": "disk full" })),
    );
    assert_ne!(title, "Save changes to b.md?");
    assert!(html.contains(&title));
    assert!(html.contains(r#"id="switch-title""#));
    assert!(html.contains(&format!(r#"role="alert">{failed}</div>"#)));
    assert!(html.contains(
        "rounded-md border border-danger/30 bg-danger/8 px-2.5 py-2 text-danger text-xs"
    ));
    assert_eq!(
        html.matches("disabled").count() - html.matches("disabled:opacity-50").count(),
        3
    );
    assert!(html.contains(&files_search_text("files.save", Some("pt-BR"), None)));
}

#[test]
fn file_tree_rows_match_react_markup() {
    let dir = dioxus_ssr::render_element(rsx! {
        FileTreeRow {
            name: "src".to_string(),
            relative_path: "src".to_string(),
            directory: true,
            depth: 0,
            expanded: true,
            icon_url: "icon.svg".to_string(),
        }
    });
    assert!(dir.contains(r#"class="flex h-9 w-full min-w-0 items-center gap-1.5 rounded-sm pr-2 text-left text-2xs font-normal leading-none transition-colors text-fg hover:bg-hover""#));
    assert!(dir.contains("padding-left: 8px;"));
    assert!(dir.contains(r#"title="src""#));
    assert!(dir.contains(r#"type="button""#));
    assert!(dir.contains("tabler-icon tabler-icon-chevron-right disclosure-chevron shrink-0 text-fg-faint duration-(--motion-duration-base)"));
    assert!(dir.contains(r#"data-open="""#));
    assert!(dir.contains(r#"<path d="M9 6l6 6l-6 6">"#));
    assert!(dir.contains(r#"class="size-3.5 shrink-0 opacity-85""#));
    assert!(dir.contains(r#"src="icon.svg""#));
    assert!(dir.contains(r#"<span class="min-w-0 flex-1 truncate tracking-normal">src</span>"#));

    let collapsed = dioxus_ssr::render_element(rsx! {
        FileTreeRow { name: "lib".to_string(), relative_path: "src/lib".to_string(), directory: true, depth: 1 }
    });
    assert!(!collapsed.contains("data-open"));
    assert!(collapsed.contains("padding-left: 20px;"));

    let loading = dioxus_ssr::render_element(rsx! {
        FileTreeRow { name: "lib".to_string(), relative_path: "src/lib".to_string(), directory: true, depth: 1, loading: true }
    });
    assert!(loading.contains(
        "tabler-icon-loader-2 shrink-0 animate-spin text-fg-faint motion-reduce:animate-pulse"
    ));
    assert!(!loading.contains("chevron"));

    let file = dioxus_ssr::render_element(rsx! {
        FileTreeRow {
            name: "a.ts".to_string(),
            relative_path: "src/lib/a.ts".to_string(),
            directory: false,
            depth: 2,
            selected: true,
            fallback_icon: rsx! { i { class: "fallback" } },
        }
    });
    assert!(file.contains("leading-none transition-colors bg-selected text-fg"));
    assert!(file.contains("padding-left: 32px;"));
    assert!(file.contains(r#"<span class="w-3 shrink-0"></span>"#));
    assert!(file.contains(r#"<i class="fallback"></i>"#));
    assert!(!file.contains("<img"));
}

#[test]
fn file_tree_message_breadcrumb_and_viewer_states() {
    for (state, text) in [
        (FileTreeListState::NoWorkspace, "files.noWorkspace"),
        (FileTreeListState::Empty, "files.empty"),
        (FileTreeListState::NoMatches, "files.noMatches"),
    ] {
        let html = dioxus_ssr::render_element(rsx! { FileTreeMessage { state } });
        assert_eq!(
            html,
            format!(
                r#"<div class="px-3 py-2 text-fg-muted text-xs">{}</div>"#,
                files_search_text(text, None, None)
            )
        );
    }
    assert_eq!(
        dioxus_ssr::render_element(rsx! { FileTreeMessage { state: FileTreeListState::Rows } }),
        ""
    );

    let crumb = dioxus_ssr::render_element(rsx! {
        FileBreadcrumb {
            cwd: "/home/u/repo".to_string(),
            relative_path: "src/a.ts".to_string(),
            dirty: true,
        }
    });
    assert!(crumb.contains(r#"title="src/a.ts""#));
    assert!(crumb.contains(r#"<span class="shrink-0 truncate text-fg-muted">repo</span>"#));
    assert!(crumb.contains(r#"<span class="min-w-0 truncate text-fg-muted">src</span>"#));
    assert!(crumb.contains(r#"<span class="min-w-0 truncate font-medium text-fg">a.ts</span>"#));
    assert!(crumb.contains("tabler-icon tabler-icon-chevron-right toolbar-icon shrink-0"));
    assert!(crumb.contains(r#"aria-label="Unsaved changes""#));
    assert_eq!(crumb.matches(r#"role="img""#).count(), 1);

    let root_only = dioxus_ssr::render_element(rsx! { FileBreadcrumb {} });
    assert!(root_only.contains(&format!(
        ">{}</span>",
        files_search_text("files.workspaceFallback", None, None)
    )));
    assert!(!root_only.contains("chevron"));

    let notice = dioxus_ssr::render_element(rsx! { KeptDraftNotice {} });
    assert!(notice.contains(r#"data-kept-draft-notice="""#));
    assert!(notice.contains(r#"role="status""#));
    assert!(notice.contains(&files_search_text("files.keptDraftNotice", None, None)));

    let empty = dioxus_ssr::render_element(rsx! { FileViewerEmpty {} });
    assert!(
        empty.contains("flex flex-col items-center justify-center text-center h-full gap-3 px-6")
    );
    assert!(empty.contains("text-fg-faint size-10 rounded-lg bg-chip-faint"));
    assert!(empty.contains("tabler-icon tabler-icon-folders"));
    assert!(empty.contains(r#"<span class="text-fg-subtle text-xs">No file open</span>"#));
    assert!(empty.contains(
        r#"<span class="text-fg-muted text-xs">Select a file from the workspace tree</span>"#
    ));

    let centered =
        dioxus_ssr::render_element(rsx! { FileViewerCentered { message: "boom".to_string() } });
    assert_eq!(
        centered,
        r#"<div class="flex h-full items-center justify-center px-4 text-center text-fg-muted text-xs">boom</div>"#
    );
}
