use dioxus::prelude::*;

#[test]
fn activity_panel_frame_matches_sidebar_section() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ActivityPanelFrame {
            aria_label: "Activity".to_string(),
            busy: true,
            event_count: 42,
            div { "content" }
        }
    });
    assert!(html.contains(r#"aria-busy="true""#));
    assert!(html.contains(r#"aria-label="Activity""#));
    assert!(html.contains("activity-panel surface-sidebar flex min-h-0 min-w-0 flex-1 flex-col"));
    assert!(html.contains(r#"data-event-count="42""#));
    assert!(html.contains(r#"data-testid="activity-timeline""#));
    assert!(html.contains(r#"data-ui-surface="sidebar""#));
    assert!(html.contains("scroll-thin min-h-0 flex-1 overflow-y-auto pt-2"));
    assert!(html.contains("content"));

    let idle = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ActivityPanelFrame {
            aria_label: "Activity".to_string(),
            busy: false,
            event_count: 0,
            div {}
        }
    });
    assert!(!idle.contains("aria-busy"));
}

#[test]
fn activity_history_control_matches_error_and_older_states() {
    let error = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ActivityHistoryControlFrame {
            kind: modus_ui_kit::ActivityHistoryControlKind::Error,
            label: "Retry".to_string(),
            retry_aria_label: "Activity failed to load. Retry".to_string(),
            disabled: true,
        }
    });
    assert!(error.contains(r#"aria-label="Activity failed to load. Retry""#));
    assert!(error.contains("mx-auto flex items-center gap-1.5 rounded-md px-2.5 py-2"));
    assert!(error.contains(r#"data-activity-retry="""#));
    assert!(error.contains("disabled"));
    assert!(error.contains("tabler-icon-alert-circle"));
    assert!(error.contains("shrink-0 text-danger"));
    assert!(error.contains(">Retry</button>"));

    let older = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ActivityHistoryControlFrame {
            kind: modus_ui_kit::ActivityHistoryControlKind::Older,
            label: "Load earlier".to_string(),
            disabled: false,
        }
    });
    assert!(older.contains("w-full rounded-md px-3 py-2 text-xs text-fg-muted"));
    assert!(older.contains(">Load earlier</button>"));
    assert!(!older.contains("data-activity-retry"));
    assert!(!older.contains("tabler-icon-alert-circle"));
}

#[test]
fn activity_skeleton_matches_text_free_bars() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ActivitySkeletonFrame {
            widths: vec!["44%".to_string(), "68%".to_string()],
        }
    });
    assert!(html.contains(r#"aria-hidden="true""#));
    assert!(html.contains(r#"class="activity-skeleton""#));
    assert!(html.contains(r#"data-activity-skeleton="""#));
    assert_eq!(html.matches("activity-skeleton__bar").count(), 2);
    assert!(html.contains("width: 44%;"));
    assert!(html.contains("width: 68%;"));
}
