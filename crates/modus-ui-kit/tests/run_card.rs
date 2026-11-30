use dioxus::prelude::*;
use modus_ui_kit::{
    ActivityRunCard, RunCard, RunCardActivityProjection, RunCardButtonSet, RunCardColors,
    RunCardHeadKind, RunCardIcon, RunCardLabels, RunCardSize, RunCardStatus, RunCardStep,
    RunCardStepState, build_run_card_view, format_run_card_duration, format_run_card_time,
    run_card_height,
};
use std::path::Path;

fn steps() -> Vec<RunCardStep> {
    vec![
        RunCardStep::new("deps", "Install dependencies")
            .icon(RunCardIcon::Package)
            .state(RunCardStepState::Done)
            .duration(2.25),
        RunCardStep::new("lint", "Lint sources")
            .icon(RunCardIcon::Search)
            .state(RunCardStepState::Skipped),
        RunCardStep::new("tests", "Run tests")
            .icon(RunCardIcon::Flask)
            .state(RunCardStepState::Failed)
            .duration(75.0),
        RunCardStep::new("deploy", "Deploy preview")
            .icon(RunCardIcon::Cloud)
            .state(RunCardStepState::Running)
            .ask("Allow deploy to staging?"),
        RunCardStep::new("notify", "Notify team").icon(RunCardIcon::Chat),
    ]
}

fn render(status: RunCardStatus) -> String {
    dioxus_ssr::render_element(rsx! {
        RunCard { status, steps: steps(), elapsed: 83.0, size: RunCardSize::Scale(1.0) }
    })
}

#[component]
fn IdleWithStart() -> Element {
    rsx! {
        RunCard {
            status: RunCardStatus::Idle,
            steps: steps(),
            on_start: move |_| {},
        }
    }
}

#[test]
fn idle_card_has_start_affordance_and_no_log_or_buttons() {
    let html = dioxus_ssr::render_element(rsx! { IdleWithStart {} });
    assert!(html.contains(r#"data-run-card="""#));
    assert!(html.contains(r#"data-status="idle""#));
    assert!(html.contains(r#"data-head-kind="idle""#));
    assert!(html.contains(r#"data-buttons="none""#));
    assert!(html.contains(r#"role="group""#));
    assert!(html.contains(r#"aria-label="Agent run""#));
    assert!(html.contains(r#"role="button""#));
    assert!(html.contains(r#"aria-label="Ready to start. Start the run""#));
    assert!(html.contains(r#"tabindex="0""#));
    assert!(html.contains(r#"data-glyph="clock""#));
    assert!(!html.contains("data-step-id"));
    assert!(html.contains(">Ready to start</div>"));
    assert!(html.contains("min-height:360px"));
}

#[test]
fn idle_card_without_start_handler_is_not_a_button() {
    let html = render(RunCardStatus::Idle);
    assert!(!html.contains(r#"role="button""#));
    assert!(!html.contains("Start the run"));
}

#[test]
fn running_card_renders_header_rows_and_run_controls() {
    let html = render(RunCardStatus::Running);
    assert!(html.contains(r#"data-status="running""#));
    assert!(html.contains(r#"data-head-kind="run""#));
    assert!(html.contains(r#"data-buttons="run""#));
    assert!(html.contains(">Deploy preview</span>"));
    assert!(html.contains(r#"data-glyph="spinner""#));
    assert!(html.contains(r#"aria-live="polite""#));
    assert!(html.contains(r#"role="status""#));
    assert!(html.contains("Running: Deploy preview</div>"));
    assert!(html.contains(r#"<ol aria-label="Finished steps""#));
    assert!(html.contains(r#"data-step-state="done""#));
    assert!(html.contains(r#"aria-label="Install dependencies, done in 2.3 seconds""#));
    assert!(html.contains(r#"aria-label="Lint sources, skipped""#));
    assert!(html.contains(r#"aria-label="Run tests, failed in 75.0 seconds""#));
    assert!(html.contains(">2.3s</span>"));
    assert!(html.contains(">skipped</span>"));
    assert!(html.contains(">1m 15s</span>"));
    assert!(
        html.contains(r#"data-glyph="x""#),
        "failed rows use the x glyph"
    );
    assert!(
        !html.contains(r#"data-step-id="deploy""#),
        "running step is the header"
    );
    assert!(
        !html.contains(r#"data-step-id="notify""#),
        "pending steps are not logged"
    );
    assert!(html.contains(r#"data-action="pause""#));
    assert!(html.contains(r#"data-action="stop""#));
    assert!(html.contains(r#"data-variant="danger""#));
    assert!(html.contains(r#"type="button""#));
    assert!(html.contains(r#"<span style="display:inline-block">1</span>"#));
}

#[test]
fn paused_card_offers_resume() {
    let html = render(RunCardStatus::Paused);
    assert!(html.contains(r#"data-head-kind="paused""#));
    assert!(html.contains(r#"data-buttons="paused""#));
    assert!(html.contains(r#"data-action="resume""#));
    assert!(html.contains(r#"data-glyph="pause""#));
    assert!(html.contains("Paused: Deploy preview</div>"));
}

#[test]
fn asking_card_renders_permission_question_and_buttons() {
    let html = render(RunCardStatus::Asking);
    assert!(html.contains(r#"data-head-kind="ask""#));
    assert!(html.contains(r#"data-buttons="ask""#));
    assert!(html.contains(">Allow deploy to staging?</span>"));
    assert!(html.contains("Needs your permission: Allow deploy to staging?</div>"));
    assert!(html.contains(r#"data-action="allow""#));
    assert!(html.contains(r#"data-action="deny""#));
    assert!(html.contains(r#"aria-label="Not now""#));
    assert!(html.contains(r#"data-glyph="question""#));
}

#[test]
fn controlled_ask_turns_running_card_into_permission_prompt() {
    let html = dioxus_ssr::render_element(rsx! {
        RunCard {
            status: RunCardStatus::Running,
            steps: steps(),
            ask: "Open the network?".to_string(),
        }
    });
    assert!(html.contains(r#"data-status="running""#));
    assert!(html.contains(r#"data-head-kind="ask""#));
    assert!(html.contains("Needs your permission: Open the network?</div>"));
}

#[test]
fn finished_and_stopped_cards_render_summary_and_done_buttons() {
    let finished = render(RunCardStatus::Finished);
    assert!(finished.contains(r#"data-head-kind="done""#));
    assert!(finished.contains(r#"data-buttons="done""#));
    assert!(finished.contains(">Finished · build ready</span>"));
    assert!(finished.contains(r#"data-glyph="check""#));
    assert!(finished.contains(r#"data-action="review""#));
    assert!(finished.contains(r#"data-action="rerun""#));
    assert!(finished.contains("background:#1cb056"));

    let stopped = render(RunCardStatus::Stopped);
    assert!(stopped.contains(r#"data-head-kind="stopped""#));
    assert!(stopped.contains(">Stopped · 1 of 5 steps</span>"));
    assert!(stopped.contains(r#"data-glyph="stop""#));
    assert!(stopped.contains("Stopped · 1 of 5 steps</div>"));
}

#[test]
fn reduced_motion_renders_static_frame() {
    let animated = render(RunCardStatus::Running);
    assert!(animated.contains(r#"data-motion="animated""#));
    assert!(animated.contains(r#"data-spinner="animated""#));
    assert!(animated.contains("transform:rotate(0deg)"));

    let still = dioxus_ssr::render_element(rsx! {
        RunCard { status: RunCardStatus::Running, steps: steps(), reduced_motion: true }
    });
    assert!(still.contains(r#"data-motion="static""#));
    assert!(still.contains(r#"data-spinner="static""#));
    assert!(still.contains("transform:rotate(40deg)"));
}

#[test]
fn custom_labels_colors_and_classes_are_applied() {
    let labels = RunCardLabels {
        finished: "Pronto".to_string(),
        review: "Revisar".to_string(),
        rerun: "Rodar de novo".to_string(),
        skipped: "pulado".to_string(),
        ..RunCardLabels::default()
    };
    let colors = RunCardColors {
        success: "rgb(1, 2, 3)".to_string(),
        background: "var(--color-card)".to_string(),
        ..RunCardColors::default()
    };
    let html = dioxus_ssr::render_element(rsx! {
        RunCard {
            status: RunCardStatus::Finished,
            steps: steps(),
            labels,
            colors,
            result: String::new(),
            title: "Execução".to_string(),
            class: "my-card".to_string(),
            style: "max-width:320px;".to_string(),
            instance_id: "r:1".to_string(),
            font: "var(--font-sans)".to_string(),
        }
    });
    assert!(html.contains(r#"class="my-card""#));
    assert!(html.contains(r#"aria-label="Execução""#));
    assert!(html.contains("font-family:var(--font-sans);max-width:320px"));
    assert!(html.contains(">Pronto</span>"));
    assert!(html.contains(r#"aria-label="Revisar""#));
    assert!(html.contains(r#"aria-label="Rodar de novo""#));
    assert!(html.contains(">pulado</span>"));
    assert!(html.contains("background:rgb(1, 2, 3)"));
    assert!(html.contains("background:var(--color-card)"));
    assert!(html.contains(r#"class="lsrcr1-btn""#));
    assert!(html.contains(".lsrcr1-btn:focus-visible"));
    assert!(html.contains(r#"class="lsrcr1-sr""#));
}

#[test]
fn hidden_controls_render_inert_buttons_and_newest_rows() {
    let html = dioxus_ssr::render_element(rsx! {
        RunCard {
            status: RunCardStatus::Running,
            steps: steps(),
            controls: false,
            max_rows: 2,
        }
    });
    assert!(html.contains(r#"data-buttons="none""#));
    assert!(html.contains("visibility:hidden"));
    assert!(html.contains(r#"tabindex="-1""#));
    assert!(
        !html.contains(r#"tabindex="0""#),
        "hidden buttons leave the tab order"
    );
    assert!(
        !html.contains(r#"data-step-id="deps""#),
        "max_rows keeps the newest rows"
    );
    assert!(html.contains(r#"data-step-id="lint""#));
    assert!(html.contains(r#"data-step-id="tests""#));
}

#[test]
fn view_derivation_matches_react_build_view() {
    let labels = RunCardLabels::default();
    let view = build_run_card_view(
        &steps(),
        RunCardStatus::Running,
        Some("tests"),
        None,
        5.0,
        &labels,
        "",
        true,
    );
    assert_eq!(view.head_kind, RunCardHeadKind::Run);
    assert_eq!(view.head_text, "Run tests");
    assert_eq!(view.head_key, "step:tests");
    assert_eq!(view.buttons, RunCardButtonSet::Run);
    assert_eq!(view.log.len(), 3);

    let idle = build_run_card_view(
        &steps(),
        RunCardStatus::Idle,
        None,
        None,
        0.0,
        &labels,
        "",
        true,
    );
    assert!(idle.log.is_empty());
    assert_eq!(idle.buttons, RunCardButtonSet::None);

    assert_eq!(format_run_card_time(83.4), "1:23");
    assert_eq!(format_run_card_time(-3.0), "0:00");
    assert_eq!(
        format_run_card_duration(Some(0.25), RunCardStepState::Done, "skipped"),
        "0.3s"
    );
    assert_eq!(run_card_height(0, false), 40.0);
}

#[test]
fn activity_slot_reuses_shared_projection_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agent/run-card.cases.json");
    let fixture: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");
    let mut rendered = 0;
    for case in fixture["cases"].as_array().expect("cases") {
        let blocks = case["input"]["blocks"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let now = case["input"]["now"].as_f64().expect("now");
        let projection = RunCardActivityProjection::from_blocks(&blocks, now);
        let expected = RunCardActivityProjection::from_value(&case["expected"]);
        assert_eq!(projection, expected, "{}", case["name"]);
        let Some(projection) = projection else {
            continue;
        };
        let current = projection.current.clone().expect("running step");
        let title = projection
            .steps
            .iter()
            .find(|step| step.id == current)
            .map(|step| step.title.clone())
            .expect("current step");
        let html = dioxus_ssr::render_element(rsx! {
            ActivityRunCard { projection, title: "Activity".to_string() }
        });
        assert!(html.contains(r#"data-testid="activity-run-card""#));
        assert!(html.contains(r#"data-status="running""#));
        assert!(html.contains(r#"data-buttons="none""#));
        assert!(html.contains("background:var(--color-card)"));
        assert!(html.contains("font-family:var(--font-sans)"));
        assert!(html.contains(&format!("Running: {title}</div>")));
        rendered += 1;
    }
    assert!(
        rendered > 0,
        "fixture exercises at least one running projection"
    );
}
