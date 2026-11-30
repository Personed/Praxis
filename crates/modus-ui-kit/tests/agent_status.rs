use dioxus::prelude::*;
use modus_ui_kit::RetryStatusBarFrame;

#[test]
fn retry_status_frame_matches_react_structure() {
    let html = dioxus_ssr::render_element(rsx! {
        RetryStatusBarFrame {
            message: "provider overloaded with a very long message".to_string(),
            info: "in 2s · attempt 1/3".to_string(),
        }
    });

    assert!(html.contains(
        "mb-2 rounded-md border border-hairline bg-chip/40 px-3 py-2 text-xs text-fg-muted"
    ));
    assert!(html.contains(r#"class="min-w-0""#));
    assert!(html.contains(r#"class="truncate""#));
    assert!(html.contains("title="));
    assert!(html.contains("retrying · in 2s · attempt 1/3"));
    assert!(html.contains("working-text--sweep"));
    assert!(html.contains(r#"data-working-text="sweep""#));
}

#[test]
fn retry_status_frame_preserves_reduced_motion_contract() {
    let html = dioxus_ssr::render_element(rsx! {
        RetryStatusBarFrame {
            message: "timeout".to_string(),
            info: "attempt 3/3".to_string(),
            reduced_motion: true,
        }
    });

    assert!(html.contains("working-text--pulse"));
    assert!(html.contains(r#"data-working-text="pulse""#));

    let paused = dioxus_ssr::render_element(rsx! {
        RetryStatusBarFrame {
            message: "timeout".to_string(),
            info: "attempt 3/3".to_string(),
            paused: true,
            reduced_motion: true,
        }
    });
    assert!(paused.contains(r#"data-working-text="static""#));
    assert!(!paused.contains("working-text--sweep"));
    assert!(!paused.contains("working-text--pulse"));
}
