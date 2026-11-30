use dioxus::prelude::*;
use modus_ui_kit::{EmptyStateContent, PanelHeader, Surface, SurfaceTone, ToolbarButton};

#[test]
fn surface_matches_react_semantics() {
    let html = dioxus_ssr::render_element(rsx! {
        Surface {
            tone: SurfaceTone::Raised,
            class: "custom-shell".to_string(),
            "content"
        }
    });

    assert!(html.contains("modus-surface"));
    assert!(html.contains("surface-raised"));
    assert!(html.contains("custom-shell"));
    assert!(html.contains("data-surface=\"raised\""));
    assert!(html.contains("content"));
}

#[test]
fn surface_defaults_to_main() {
    let html = dioxus_ssr::render_element(rsx! {
        Surface { "content" }
    });

    assert!(html.contains("surface-main"));
    assert!(html.contains("data-surface=\"main\""));
}

#[test]
fn panel_header_renders_title_and_optional_actions() {
    let html = dioxus_ssr::render_element(rsx! {
        PanelHeader {
            title: "Activity".to_string(),
            button { "action" }
        }
    });

    assert!(html.contains("flex h-9 shrink-0 items-center justify-between px-3"));
    assert!(html.contains("text-sm font-normal text-fg-subtle"));
    assert!(html.contains("Activity"));
    assert!(html.contains("action"));
}

#[test]
fn empty_state_content_preserves_compact_copy_classes() {
    let html = dioxus_ssr::render_element(rsx! {
        EmptyStateContent {
            hint: "No runs yet".to_string(),
            description: "Start a run to see activity.".to_string(),
            compact: true,
            icon: rsx! { span { "icon" } },
            action: rsx! { button { "cta" } }
        }
    });

    assert!(html.contains("gap-1 px-5 py-10"));
    assert!(html.contains("No runs yet"));
    assert!(html.contains("Start a run to see activity."));
    assert!(html.contains("max-w-[300px]"));
    assert!(html.contains("icon"));
    assert!(html.contains("cta"));
}

#[test]
fn toolbar_button_preserves_chrome_classes_and_state() {
    let html = dioxus_ssr::render_element(rsx! {
        ToolbarButton {
            label: "Open inspector".to_string(),
            active: true,
            disabled: true,
            pressed: true,
            span { "glyph" }
        }
    });

    assert!(html.contains("toolbar-icon-button"));
    assert!(html.contains("app-no-drag"));
    assert!(html.contains("bg-active"));
    assert!(html.contains("cursor-not-allowed opacity-40"));
    assert!(html.contains("aria-label=\"Open inspector\""));
    assert!(html.contains("aria-pressed=\"true\""));
    assert!(html.contains("data-active=\"true\""));
    assert!(html.contains("disabled"));
    assert!(html.contains("glyph"));
}

#[test]
fn streaming_caret_matches_react_semantics() {
    let active = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::StreamingCaret { active: true, class: "extra".to_string() }
    });
    assert!(active.contains("streaming-caret"));
    assert!(active.contains("extra"));
    assert!(active.contains("▏"));

    let idle = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::StreamingCaret { active: false }
    });
    assert!(!idle.contains("streaming-caret"));
}

#[test]
fn send_stop_icon_preserves_busy_crossfade_state() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::SendStopIcon { busy: true, class: "size-4".to_string() }
    });
    assert!(html.contains("inline-grid place-items-center"));
    assert!(html.contains("size-4"));
    assert!(html.contains("data-icon=\"send\""));
    assert!(html.contains("data-icon=\"stop\""));
    assert!(html.contains("data-visible=\"true\""));
    assert!(html.contains("motion-reduce:transition-reduced-fade"));
    assert!(html.contains("scale-100 opacity-100"));
}

#[test]
fn loading_fallback_matches_react_semantics() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ModusLoadingFallback {}
    });
    assert!(html.contains("modus-loading-fallback"));
    assert!(html.contains("modus-loading-mark"));
    assert!(html.contains("aria-label=\"Loading Modus\""));
}

#[test]
fn copy_button_preserves_visual_state_and_copied_attribute() {
    let copied = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::CopyButton { copied: true, class: "extra".to_string() }
    });
    assert!(copied.contains("copy-button"));
    assert!(copied.contains("copy-button-idle"));
    assert!(copied.contains("copy-button-done"));
    assert!(copied.contains("data-copied=\"true\""));
    assert!(copied.contains("aria-label=\"Copy\""));

    let idle = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::CopyButton { copied: false }
    });
    assert!(!idle.contains("data-copied"));
}

#[test]
fn task_check_preserves_checked_and_motion_attributes() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::TaskCheck {
            checked: true,
            aria_label: "Done".to_string(),
            size: 20,
            pop: true,
            reduced_motion: true,
        }
    });
    assert!(html.contains("task-check"));
    assert!(html.contains("data-state=\"checked\""));
    assert!(html.contains("data-pop"));
    assert!(html.contains("data-reduced-motion"));
    assert!(html.contains("width:20px;height:20px"));
    assert!(html.contains("task-check__mark"));

    let unchecked = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::TaskCheck { checked: false, aria_label: "Todo".to_string() }
    });
    assert!(unchecked.contains("data-state=\"unchecked\""));
    assert!(!unchecked.contains("task-check__mark"));
}

#[test]
fn working_text_preserves_mode_contract() {
    let sweep = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::WorkingText { class: "extra".to_string(), text: "Working".to_string() }
    });
    assert!(sweep.contains("working-text"));
    assert!(sweep.contains("working-text--sweep"));
    assert!(sweep.contains("data-working-text=\"sweep\""));
    assert!(sweep.contains("extra"));

    let pulse = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::WorkingText { reduced_motion: true, text: "Working".to_string() }
    });
    assert!(pulse.contains("working-text--pulse"));
    assert!(pulse.contains("data-working-text=\"pulse\""));

    let paused = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::WorkingText { paused: true, reduced_motion: true, text: "Working".to_string() }
    });
    assert!(paused.contains("data-working-text=\"static\""));
    assert!(!paused.contains("working-text--"));
}

#[test]
fn composer_running_sweep_matches_react_semantics() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ComposerRunningSweep {}
    });
    assert!(html.contains("composer-running-sweep"));
    assert!(html.contains("aria-hidden=\"true\""));
    assert!(html.contains("data-composer-running"));
}

#[test]
fn reveal_on_mount_preserves_static_and_enter_modes() {
    let entered = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::RevealOnMount { animate: true, class: "row".to_string(), "new block" }
    });
    assert!(entered.contains("data-reveal=\"enter\""));
    assert!(entered.contains("row"));
    assert!(entered.contains("new block"));

    let durable = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::RevealOnMount { animate: false, "old block" }
    });
    assert!(durable.contains("data-reveal=\"static\""));
}

#[test]
fn vortex_mark_preserves_generated_dot_grid_and_reduced_motion_style() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::VortexMark { class: "size-4".to_string() }
    });
    assert!(html.contains("vortex-mark text-fg"));
    assert!(html.contains("size-4"));
    assert!(html.contains("0 0 56 56"));
    assert!(html.contains("vortex-mark-breathe"));
    assert!(html.matches("href=\"#vortex-b\"").count() == 25);
    assert!(html.matches("class=\"vl ").count() == 25);
    assert!(html.contains("d44"));
}

#[test]
fn agent_presence_dot_preserves_state_visuals_and_labels() {
    let working = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::AgentPresenceDot {
            state: modus_ui_kit::AgentPresenceState::Working,
            class: "extra".to_string(),
        }
    });
    assert!(working.contains("size-2 shrink-0 rounded-full"));
    assert!(working.contains("bg-success animate-pulse"));
    assert!(working.contains("data-presence=\"working\""));
    assert!(working.contains("title=\"Working\""));
    assert!(working.contains("extra"));

    let waiting = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::AgentPresenceDot { state: modus_ui_kit::AgentPresenceState::Waiting }
    });
    assert!(waiting.contains("bg-amber-400 animate-pulse"));
    assert!(waiting.contains("title=\"Waiting for you\""));

    let archived = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::AgentPresenceDot { state: modus_ui_kit::AgentPresenceState::Archived }
    });
    assert!(archived.contains("bg-fg-faint/60"));
    assert!(archived.contains("data-presence=\"archived\""));
}

#[test]
fn thinking_states_preserves_initial_sizer_and_swap_contract() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ThinkingStates {
            label: "Reviewing evidence".to_string(),
            class: "extra".to_string(),
        }
    });
    assert!(html.contains("t-think"));
    assert!(html.contains("extra"));
    assert!(html.contains("--think-swap:160ms"));
    assert!(html.contains("--think-distance:8px"));
    assert!(html.contains("--think-blur:2px"));
    assert!(html.contains("--think-shimmer:2s"));
    assert!(html.contains("t-think-sizer"));
    assert!(html.contains("t-think-text"));
    assert!(html.contains("data-text=\"Reviewing evidence\""));
    assert!(html.matches("Reviewing evidence").count() >= 2);

    let reduced = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ThinkingStates {
            label: "Working".to_string(),
            reduced_motion: true,
        }
    });
    assert!(reduced.contains("--think-swap:120ms"));
}

#[test]
fn format_work_elapsed_matches_react_status_line() {
    assert_eq!(modus_ui_kit::format_work_elapsed(0.0), "0.0s");
    assert_eq!(modus_ui_kit::format_work_elapsed(12.34), "12.3s");
    assert_eq!(modus_ui_kit::format_work_elapsed(59.96), "1m 00.0s");
    assert_eq!(modus_ui_kit::format_work_elapsed(65.0), "1m 05.0s");
}

#[test]
fn work_status_line_preserves_working_crossfade_contract() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::WorkStatusLine {
            working: true,
            label: "Reviewing evidence".to_string(),
            done_label: "Worked".to_string(),
            class: "extra".to_string(),
            reduced_motion: true,
        }
    });
    assert!(html.contains("work-status-line"));
    assert!(html.contains("extra"));
    assert!(html.contains("data-state=\"working\""));
    assert!(html.contains("work-status-line__labels"));
    assert!(html.contains("data-reduced"));
    assert!(html.contains("data-layer=\"working\""));
    assert!(html.contains("data-visible=\"true\""));
    assert!(html.contains("data-layer=\"done\""));
    assert!(html.contains("work-status-line__glyph"));
    assert!(html.contains("data-working"));
    assert!(html.contains("data-working-text=\"pulse\""));
    assert!(html.contains("role=\"status\""));
    assert!(html.contains("Reviewing evidence"));
    assert!(!html.contains("work-status-line__toggle"));
}

#[test]
fn work_status_line_preserves_done_disclosure_timer_and_steps() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::WorkStatusLine {
            working: false,
            label: "Working".to_string(),
            done_label: "Worked for".to_string(),
            steps: vec!["planned".to_string(), "verified".to_string()],
            default_open: true,
            show_timer: true,
            elapsed: 65.0,
            shimmer: false,
            font_size: 14.0,
            color: "rgb(1 2 3)".to_string(),
            list_id: "steps-id".to_string(),
        }
    });
    assert!(html.contains("data-state=\"done\""));
    assert!(html.contains("work-status-line__toggle"));
    assert!(html.contains("aria-controls=\"steps-id\""));
    assert!(html.contains("aria-expanded=\"true\""));
    assert!(html.contains("work-status-line__chevron"));
    assert!(html.contains("data-open"));
    assert!(html.contains("work-status-line__steps"));
    assert!(html.contains("id=\"steps-id\""));
    assert!(!html.contains(" hidden"));
    assert!(html.contains("planned"));
    assert!(html.contains("verified"));
    assert!(html.contains("Worked for 1m 05.0s"));
    assert!(html.contains("font-size:14px"));
    assert!(html.contains("color:rgb(1 2 3)"));
    assert!(html.contains("width=\"15\""));
    assert!(html.contains("height=\"15\""));
}

#[test]
fn context_usage_ring_matches_react_geometry() {
    let html = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ContextUsageRing { percent: Some(50.0) }
    });
    assert!(html.contains("stroke=\"currentColor\""));
    assert!(html.contains("stroke_dashoffset") || html.contains("stroke-dashoffset"));
    assert!(!html.contains("opacity-0"));

    let unknown = dioxus_ssr::render_element(rsx! {
        modus_ui_kit::ContextUsageRing { percent: None }
    });
    assert!(unknown.contains("opacity-0"));
}
