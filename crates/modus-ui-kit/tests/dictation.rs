use dioxus::prelude::*;
use modus_ui_contracts::{DictationAvailability, DictationMessage, DictationPhase};
use modus_ui_kit::{
    DICTATION_DUNE_REDUCED_MOTION_LEVEL, DictationButton, DictationDune,
    dictation_dune_target_level,
};

fn button(
    phase: DictationPhase,
    availability: DictationAvailability,
    locale: Option<&str>,
) -> String {
    dioxus_ssr::render_element(rsx! {
        DictationButton {
            phase,
            availability,
            seconds: 65.4,
            locale: locale.map(str::to_string),
        }
    })
}

fn dune(phase: DictationPhase, words: &[&str], error: Option<DictationMessage>) -> String {
    dioxus_ssr::render_element(rsx! {
        DictationDune {
            phase,
            words: words.iter().map(|word| word.to_string()).collect::<Vec<_>>(),
            seconds: 65.0,
            error,
        }
    })
}

#[component]
fn DuneWithHandlers() -> Element {
    rsx! {
        DictationDune {
            phase: DictationPhase::Listening,
            words: vec!["ship".to_string()],
            seconds: 3.0,
            reduced_motion: true,
            on_stop: move |_| {},
            on_cancel: move |_| {},
        }
    }
}

#[test]
fn idle_button_offers_dictation() {
    let html = button(DictationPhase::Idle, DictationAvailability::Available, None);
    assert!(html.contains(r#"aria-label="Dictate""#));
    assert!(html.contains(r#"aria-pressed="false""#));
    assert!(
        html.contains(r#"class="prompt-bar__tool prompt-bar__tool--expand prompt-bar__record""#)
    );
    assert!(html.contains(r#"data-testid="composer-dictation-button""#));
    assert!(html.contains(r#"title="Dictate""#));
    assert!(html.contains(r#"type="button""#));
    assert!(
        html.contains(r#"<span aria-hidden="true" class="prompt-bar__tool-label">Dictate</span>"#)
    );
    assert!(html.contains(r#"width="15""#) && html.contains(r#"stroke-width="2""#));
    assert!(!html.contains("data-recording"));
    assert!(!html.contains("aria-disabled"));
    assert!(!html.contains("data-unavailable"));
}

#[test]
fn recording_button_shows_clock_and_stop_copy() {
    for phase in [
        DictationPhase::Listening,
        DictationPhase::Finishing,
        DictationPhase::Requesting,
    ] {
        let html = button(phase, DictationAvailability::Available, None);
        assert!(html.contains(r#"aria-label="Stop dictation""#));
        assert!(html.contains(r#"aria-pressed="true""#));
        assert!(html.contains(r#"data-recording="""#));
        assert!(html.contains(r#"title="Stop dictation and insert text""#));
        assert!(html.contains(">1:05</span>"));
    }
}

#[test]
fn unavailable_button_is_inert_with_reason() {
    let availability = DictationAvailability::Unavailable {
        reason: "dictation.unavailable.macShell".to_string(),
    };
    let html = button(DictationPhase::Unavailable, availability, Some("pt-BR"));
    let reason =
        modus_ui_contracts::shell_text("dictation.unavailable.macShell", Some("pt-BR"), None);
    assert!(html.contains(&format!(r#"aria-description="{reason}""#)));
    assert!(html.contains(&format!(r#"title="{reason}""#)));
    assert!(html.contains(r#"aria-disabled="true""#));
    assert!(html.contains(r#"data-unavailable="""#));
    assert!(html.contains(r#"aria-label="Ditar""#));
}

#[test]
fn listening_dune_shows_placeholder_status_clock_and_controls() {
    let html = dune(DictationPhase::Listening, &[], None);
    assert!(html.contains(
        r#"<section aria-label="Dictation" class="dictation-dune" data-phase="listening""#
    ));
    assert!(html.contains(r#"data-testid="dictation-dune""#));
    assert!(!html.contains("data-reduced-motion"));
    assert!(
        html.contains(r#"<canvas aria-hidden="true" class="dictation-dune__canvas"></canvas>"#)
    );
    assert!(html.contains(r#"<span class="dictation-dune__placeholder">Start speaking…</span>"#));
    assert!(
        html.contains(r#"<span class="dictation-dune__status" role="status">Listening</span>"#)
    );
    assert!(html.contains(r#"<span class="dictation-dune__clock">1:05</span>"#));
    assert!(html.contains(r#"aria-label="Cancel dictation""#));
    assert!(html.contains(r#"aria-label="Stop dictation and insert text""#));
    assert!(html.contains(r#"title="Stop and insert""#));
    assert!(!html.contains("disabled"));
}

#[test]
fn dune_renders_each_word_and_a_spoken_transcript() {
    let html = dune(DictationPhase::Listening, &["ship", "it"], None);
    assert!(html.contains(r#"<span aria-hidden="true" class="dictation-dune__word">ship</span><span aria-hidden="true" class="dictation-dune__word">it</span><span class="sr-only">ship it</span>"#));
    assert!(!html.contains("dictation-dune__placeholder"));
}

#[test]
fn finishing_dune_disables_stop() {
    let html = dune(DictationPhase::Finishing, &["ok"], None);
    assert!(html.contains("Finishing"));
    assert!(html.contains("disabled"));
}

#[test]
fn error_dune_shows_message_and_hides_stop() {
    let html = dune(
        DictationPhase::Error,
        &[],
        Some(modus_ui_contracts::dictation_error_message("bad-grammar")),
    );
    assert!(html.contains(r#"data-phase="error""#));
    assert!(html.contains(r#"<span class="dictation-dune__status" data-error="" role="status">Dictation stopped (bad-grammar).</span>"#));
    assert!(html.contains(r#"<span class="dictation-dune__placeholder"></span>"#));
    assert!(!html.contains("Stop dictation and insert text"));
    assert!(html.contains("Cancel dictation"));
}

#[test]
fn idle_dune_has_empty_status() {
    let html = dune(DictationPhase::Idle, &[], None);
    assert!(html.contains(r#"<span class="dictation-dune__status" role="status"></span>"#));
    assert!(!html.contains("Stop dictation and insert text"));
}

#[test]
fn reduced_motion_dune_marks_the_static_frame() {
    let html = dioxus_ssr::render_element(rsx! { DuneWithHandlers {} });
    assert!(html.contains(r#"data-reduced-motion="""#));
    assert!(html.contains(">0:03</span>"));
}

#[test]
fn dune_target_level_follows_phase() {
    assert_eq!(
        dictation_dune_target_level(DictationPhase::Listening, 0.6),
        0.6
    );
    assert_eq!(
        dictation_dune_target_level(DictationPhase::Finishing, 0.6),
        0.08
    );
    assert_eq!(dictation_dune_target_level(DictationPhase::Idle, 0.6), 0.0);
    assert_eq!(DICTATION_DUNE_REDUCED_MOTION_LEVEL, 0.18);
}
