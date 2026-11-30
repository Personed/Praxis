//! Controlled Dioxus counterparts of `features/dictation/DictationButton.tsx`
//! and a static frame of `features/dictation/DictationDune.tsx`.
//!
//! These components render the semantic markup, classes, `data-*` state,
//! localized copy, transcript words and stop/cancel controls. The host keeps:
//!
//! - the Web Speech session, microphone analyser and the 250 ms recording
//!   clock (`seconds` is passed in);
//! - the canvas: the dot dune, its rAF loop, level smoothing
//!   ([`modus_ui_contracts::smooth_level`]), grains blown into new words
//!   ([`modus_ui_contracts::shared_word_prefix`]) and ResizeObserver repaints.
//!   SSR emits an empty `dictation-dune__canvas`;
//! - `prefers-reduced-motion` detection: pass `reduced_motion`, which sets
//!   `data-reduced-motion` and means the host paints the dune once at
//!   [`DICTATION_DUNE_REDUCED_MOTION_LEVEL`] without grains or a frame loop.

use dioxus::prelude::*;
use modus_ui_contracts::{
    DictationAvailability, DictationMessage, DictationPhase, DictationStopControl,
    dictation_status_label, dictation_stop_control, format_dictation_clock, is_dictation_live,
    shell_text,
};

/// Grid pitch of the dune dots, in CSS pixels.
pub const DICTATION_DUNE_CELL_PX: f64 = 5.0;
/// Grains blown from the crest into each newly recognised word.
pub const DICTATION_DUNE_GRAINS_PER_WORD: usize = 14;
/// Fixed dune height used for the single reduced-motion paint.
pub const DICTATION_DUNE_REDUCED_MOTION_LEVEL: f64 = 0.18;

/// Level the dune animates toward: the live voice level while listening, a
/// low idle swell while finishing, flat otherwise.
pub fn dictation_dune_target_level(phase: DictationPhase, voice_level: f64) -> f64 {
    match phase {
        DictationPhase::Listening => voice_level,
        DictationPhase::Finishing => 0.08,
        _ => 0.0,
    }
}

const MIC_PATHS: &[&str] = &[
    "M7 6.5C7 4.01472 9.01472 2 11.5 2C13.9853 2 16 4.01472 16 6.5V11.5C16 13.9853 13.9853 16 11.5 16C9.01472 16 7 13.9853 7 11.5V6.5Z",
    "M11.5 19H11.0828C7.57267 19 4.57706 16.4623 4 13M11.5 19H11.9172C15.4273 19 18.4229 16.4623 19 13M11.5 19V22",
];
const CANCEL_PATHS: &[&str] = &["M18.9991 19L5 5.00098", "M19 5L5.00092 18.999"];
const TICK_PATHS: &[&str] = &["M5 14L8.5 17.5L19 6.5"];

/// `HugeiconsIcon` markup for a stroke-only free icon.
fn hugeicon(
    paths: &'static [&'static str],
    size: &'static str,
    stroke_width: &'static str,
) -> Element {
    rsx! {
        svg {
            xmlns: "http://www.w3.org/2000/svg",
            width: size,
            height: size,
            view_box: "0 0 24 24",
            fill: "none",
            color: "currentColor",
            class: "",
            stroke_width,
            stroke: "currentColor",
            for d in paths.iter() {
                path {
                    d: *d,
                    stroke: "currentColor",
                    stroke_linecap: "round",
                    stroke_linejoin: "round",
                    stroke_width,
                }
            }
        }
    }
}

fn text(key: &str, locale: Option<&str>) -> String {
    shell_text(key, locale, None)
}

fn message_text(message: &DictationMessage, locale: Option<&str>) -> String {
    shell_text(&message.key, locale, message.vars().as_ref())
}

/// Toolbar record pill. When the runtime cannot dictate it stays visible but
/// inert (`aria-disabled`), with the precise reason as tooltip and description.
#[component]
pub fn DictationButton(
    phase: DictationPhase,
    availability: DictationAvailability,
    seconds: f64,
    locale: Option<String>,
    on_toggle: Option<EventHandler<()>>,
) -> Element {
    let locale = locale.as_deref();
    let recording = is_dictation_live(phase);
    let reason = availability.reason().map(|key| text(key, locale));
    let unavailable = reason.is_some();
    let reason_text = reason.clone().unwrap_or_default();
    let label = text(
        if recording {
            "dictation.stop"
        } else {
            "dictation.dictate"
        },
        locale,
    );
    let title = reason.unwrap_or_else(|| {
        text(
            if recording {
                "dictation.stopAndInsert"
            } else {
                "dictation.dictate"
            },
            locale,
        )
    });
    let pill_text = if recording {
        format_dictation_clock(seconds)
    } else {
        text("dictation.dictate", locale)
    };
    rsx! {
        button {
            "aria-description": if unavailable { reason_text.clone() },
            "aria-disabled": if unavailable { "true" },
            "aria-label": label,
            "aria-pressed": if recording { "true" } else { "false" },
            class: "prompt-bar__tool prompt-bar__tool--expand prompt-bar__record",
            "data-recording": if recording { "" },
            "data-testid": "composer-dictation-button",
            "data-unavailable": if unavailable { "" },
            onclick: move |_| {
                if !unavailable && let Some(handler) = on_toggle {
                    handler.call(());
                }
            },
            onmousedown: move |event| event.prevent_default(),
            title,
            r#type: "button",
            {hugeicon(MIC_PATHS, "15", "2")}
            span { "aria-hidden": "true", class: "prompt-bar__tool-label", "{pill_text}" }
        }
    }
}

/// Voice-input panel frame: transcript words, status, clock and controls over
/// an empty canvas that the host animates (see the module docs).
#[component]
pub fn DictationDune(
    phase: DictationPhase,
    words: Vec<String>,
    seconds: f64,
    error: Option<DictationMessage>,
    placeholder: Option<String>,
    locale: Option<String>,
    reduced_motion: Option<bool>,
    on_stop: Option<EventHandler<()>>,
    on_cancel: Option<EventHandler<()>>,
) -> Element {
    let locale = locale.as_deref();
    let reduced_motion = reduced_motion.unwrap_or(false);
    let status = match (&error, dictation_status_label(phase)) {
        (Some(message), _) => message_text(message, locale),
        (None, Some(key)) => text(key, locale),
        (None, None) => String::new(),
    };
    let has_error = error.is_some();
    let stop_control = dictation_stop_control(phase);
    let placeholder_text = if phase == DictationPhase::Error {
        String::new()
    } else {
        placeholder.unwrap_or_else(|| text("dictation.placeholder", locale))
    };
    let spoken = words.join(" ");
    let has_words = !words.is_empty();
    let cancel_label = text("dictation.cancel", locale);
    rsx! {
        section {
            "aria-label": text("dictation.panel", locale),
            class: "dictation-dune",
            "data-phase": phase.as_str(),
            "data-reduced-motion": if reduced_motion { "" },
            "data-testid": "dictation-dune",
            canvas { "aria-hidden": "true", class: "dictation-dune__canvas" }
            p { "aria-live": "polite", class: "dictation-dune__transcript",
                for word in words.iter() {
                    span { "aria-hidden": "true", class: "dictation-dune__word", "{word}" }
                }
                if has_words {
                    span { class: "sr-only", "{spoken}" }
                } else {
                    span { class: "dictation-dune__placeholder", "{placeholder_text}" }
                }
            }
            div { class: "dictation-dune__bar",
                span { "aria-hidden": "true", class: "dictation-dune__dot" }
                span {
                    class: "dictation-dune__status",
                    "data-error": if has_error { "" },
                    role: "status",
                    "{status}"
                }
                span { class: "dictation-dune__clock", "{format_dictation_clock(seconds)}" }
                span { class: "dictation-dune__spacer" }
                button {
                    "aria-label": cancel_label.clone(),
                    class: "dictation-dune__action",
                    onclick: move |_| {
                        if let Some(handler) = on_cancel {
                            handler.call(());
                        }
                    },
                    onmousedown: move |event| event.prevent_default(),
                    title: cancel_label,
                    r#type: "button",
                    {hugeicon(CANCEL_PATHS, "13", "2.2")}
                }
                if stop_control != DictationStopControl::Hidden {
                    button {
                        "aria-label": text("dictation.stopAndInsert", locale),
                        class: "dictation-dune__action dictation-dune__action--primary",
                        disabled: stop_control == DictationStopControl::Disabled,
                        onclick: move |_| {
                            if let Some(handler) = on_stop {
                                handler.call(());
                            }
                        },
                        onmousedown: move |event| event.prevent_default(),
                        title: text("dictation.stopShort", locale),
                        r#type: "button",
                        {hugeicon(TICK_PATHS, "13", "2.4")}
                    }
                }
            }
        }
    }
}
