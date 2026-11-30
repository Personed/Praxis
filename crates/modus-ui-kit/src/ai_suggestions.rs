//! Prompt suggestion chips matching `components/ui/ai-suggestions.tsx`.
//!
//! SSR emits the settled frame (every chip visible at rest) with the
//! semantic structure, classes, `type="button"` chips, and `on_select`
//! callback. Motion is host-bound: the `motion/react` `AnimatePresence`
//! enter/exit (opacity 0 -> 1, scale 0.94 -> 1, y 6px -> 0), the spring
//! (`bounce: 0.1`, `duration: 0.25`), `layout` reflow animation, the
//! `whileTap` 0.97 press scale, the centre-out stagger playback, and
//! `prefers-reduced-motion` detection. The host passes `reduced_motion`; the
//! markup then carries `data-motion="static"` and no stagger delays (React
//! swaps to `reducedFade`, an opacity-only linear fade without stagger, no
//! layout or tap motion). Otherwise each chip exposes
//! `data-stagger-delay-ms`, its [`modus_ui_contracts::centre_out_order`]
//! distance times [`AI_SUGGESTION_STAGGER_MS`], for the host animation.

use dioxus::prelude::*;

use crate::joined_class;

/// Per-step entrance delay of the centre-out stagger (React `STAGGER_SECONDS`).
pub const AI_SUGGESTION_STAGGER_MS: f64 = 45.0;

const CHIP_CLASS: &str = "cursor-pointer rounded-full border border-border bg-background px-3 py-1.5 text-left text-foreground text-sm transition-colors hover:border-foreground/30 hover:bg-muted";

/// One suggestion chip (`AISuggestion`).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AISuggestion {
    pub id: String,
    pub label: String,
}

impl AISuggestion {
    pub fn new(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
        }
    }
}

/// Entrance delays in milliseconds, radiating from the middle chip.
pub fn ai_suggestion_stagger_delays_ms(count: usize) -> Vec<f64> {
    modus_ui_contracts::centre_out_order(count)
        .into_iter()
        .map(|distance| distance * AI_SUGGESTION_STAGGER_MS)
        .collect()
}

/// Suggestion chip row with an optional uppercase heading (`AISuggestions`).
#[component]
pub fn AISuggestions(
    suggestions: Vec<AISuggestion>,
    label: Option<String>,
    class: Option<String>,
    on_select: Option<EventHandler<AISuggestion>>,
    reduced_motion: Option<bool>,
) -> Element {
    let reduced = reduced_motion.unwrap_or(false);
    let delays = ai_suggestion_stagger_delays_ms(suggestions.len());
    let label = label.filter(|label| !label.is_empty());
    let chips = suggestions
        .into_iter()
        .zip(delays)
        .map(|(suggestion, delay)| (suggestion, (!reduced).then(|| delay.to_string())));
    rsx! {
        div {
            class: joined_class(["flex w-full flex-col gap-2", class.as_deref().unwrap_or("")]),
            "data-motion": if reduced { "static" } else { "animated" },
            if let Some(label) = label {
                p { class: "text-muted-foreground text-xs uppercase tracking-wide", "{label}" }
            }
            ul { class: "flex list-none flex-wrap gap-2",
                for (suggestion , delay) in chips {
                    li {
                        key: "{suggestion.id}",
                        "data-suggestion-id": suggestion.id.clone(),
                        "data-stagger-delay-ms": delay,
                        button {
                            class: CHIP_CLASS,
                            r#type: "button",
                            onclick: {
                                let suggestion = suggestion.clone();
                                move |_| {
                                    if let Some(handler) = on_select {
                                        handler.call(suggestion.clone());
                                    }
                                }
                            },
                            "{suggestion.label}"
                        }
                    }
                }
            }
        }
    }
}
