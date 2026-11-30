use dioxus::prelude::*;
use modus_ui_kit::{DiffFileNoticeFrame, DiffLargePreviewNoticeFrame, DiffPreviewNoticeFrame};

#[test]
fn diff_preview_notice_matches_shared_chrome() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffPreviewNoticeFrame { "Preview unavailable." }
    });
    assert!(
        html.contains("mx-1 mb-1 flex items-center justify-between gap-3 rounded-lg bg-code-bg")
    );
    assert!(html.contains("Preview unavailable."));
}

#[test]
fn diff_file_notice_matches_binary_state() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffFileNoticeFrame {
            message: "Binary file — no text preview.".to_string(),
            show_open_action: true,
        }
    });
    assert!(html.contains("tabler-icon-file-unknown"));
    assert!(html.contains("Binary file"));
    assert!(html.contains("Open file"));

    let plain = dioxus_ssr::render_element(rsx! {
        DiffFileNoticeFrame {
            message: "File exceeds 4 MB — open it externally.".to_string(),
            show_open_action: false,
        }
    });
    assert!(!plain.contains("Open file"));
}

#[test]
fn diff_large_preview_notice_matches_gate_states() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffLargePreviewNoticeFrame {
            detail: "812 changed lines".to_string(),
            busy: false,
        }
    });
    assert!(html.contains("Large diff — 812 changed lines."));
    assert!(html.contains("Render anyway"));
    assert!(!html.contains("disabled=\"\""));

    let busy = dioxus_ssr::render_element(rsx! {
        DiffLargePreviewNoticeFrame {
            detail: "2.2 MB preview".to_string(),
            busy: true,
        }
    });
    assert!(busy.contains("Preparing…"));
    assert!(busy.contains("disabled"));
}
