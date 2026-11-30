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

#[test]
fn chat_run_status_frame_matches_composer_status_slot() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ChatRunStatusFrame {
            label: "Running npm test".to_string(),
            show_activity: true,
        }
    });
    assert!(html.contains(r#"data-testid="chat-run-status-slot""#));
    assert!(html.contains("pointer-events-none absolute bottom-full inset-x-0 z-20 mb-2"));
    assert!(html.contains(r#"data-testid="chat-run-status""#));
    assert!(html.contains(r#"role="status""#));
    assert!(html.contains("vortex-mark text-fg size-4 shrink-0"));
    assert!(html.contains(r#"data-testid="chat-run-status-label""#));
    assert!(html.contains(r#"title="Running npm test""#));
    assert!(html.contains(">Running npm test</span>"));
    assert!(html.contains(">Activity</button>"));

    let without_action = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ChatRunStatusFrame {
            label: "Thinking…".to_string(),
            show_activity: false,
        }
    });
    assert!(!without_action.contains(">Activity</button>"));
}

#[test]
fn working_subagent_bar_matches_composer_rail_rows() {
    let empty = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::WorkingSubagentBarFrame {
            items: vec![],
            expanded: false,
        }
    });
    assert!(!empty.contains("Working"));

    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::WorkingSubagentBarFrame {
            expanded: true,
            items: vec![
                modus_ui_kit::WorkingSubagentRow {
                    id: "child-1".to_string(),
                    task: "Port diff panel".to_string(),
                    activity_label: "Editing Rust".to_string(),
                },
                modus_ui_kit::WorkingSubagentRow {
                    id: "child-2".to_string(),
                    task: "Port settings".to_string(),
                    activity_label: "Running tests".to_string(),
                },
            ],
        }
    });
    assert!(html.contains(">2 Working</span>"));
    assert!(html.contains(r#"aria-expanded="true""#));
    assert!(html.contains("border-hairline-soft border-t px-1 pt-1 pb-1.5"));
    assert!(html.contains(">Port diff panel</span>"));
    assert!(html.contains(">Editing Rust</span>"));
    assert!(html.contains(">Port settings</span>"));
    assert!(html.contains(">Running tests</span>"));
    assert_eq!(html.matches("tabler-icon-layout-board").count(), 2);
    assert!(html.contains("group/row flex w-full items-center gap-2 rounded-md px-2 py-1.5"));
}
