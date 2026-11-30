use dioxus::prelude::*;

/// Settled frame of `ContentTransition`.
///
/// The React component mounts with `initial={false}`, so its resting DOM is the
/// keyed wrapper with `opacity: 1; transform: none;`. The fade-out-then-in swap
/// (`AnimatePresence mode="wait"`, 4px rise, -2px exit, reduced-motion swap
/// fade) is a host motion-runtime concern; `data-transition-key` exposes the
/// swap key so the host can detect content changes. Timing values come from
/// `modus_ui_contracts::{motion_tween, motion_offset, swap_motion_transition}`.
#[component]
pub fn ContentTransitionFrame(
    children: Element,
    transition_key: String,
    class: Option<String>,
) -> Element {
    rsx! {
        div {
            class,
            "data-transition-key": transition_key,
            style: "opacity: 1; transform: none;",
            {children}
        }
    }
}
