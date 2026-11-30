use dioxus::prelude::*;

use crate::joined_class;

/// Preferred tooltip side, matching the `side` prop of `Tooltip.tsx`.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum TooltipSide {
    Top,
    #[default]
    Bottom,
    Left,
    Right,
}

impl TooltipSide {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Bottom => "bottom",
            Self::Left => "left",
            Self::Right => "right",
        }
    }
}

/// Enter/exit treatment of the tooltip popup, matching the `motion` prop.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum TooltipMotion {
    #[default]
    Scale,
    Fade,
}

impl TooltipMotion {
    pub fn class(self) -> &'static str {
        match self {
            Self::Fade => {
                "transition-opacity duration-(--motion-duration-fast) ease-standard data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-reduced-fade"
            }
            Self::Scale => {
                "transition-[transform,opacity,scale] duration-(--motion-duration-base) ease-standard data-[ending-style]:scale-[0.96] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.96] data-[starting-style]:opacity-0 motion-reduce:transition-reduced-fade"
            }
        }
    }
}

pub const TOOLTIP_DEFAULT_SIDE_OFFSET: u32 = 8;

/// Popup class string used by `Tooltip.tsx` for the given motion.
pub fn tooltip_popup_class(motion: TooltipMotion) -> String {
    joined_class([
        "origin-(--transform-origin) popup-chrome px-2 py-1 text-fg text-xs",
        motion.class(),
    ])
}

/// Static open frame of the tooltip positioner and popup.
///
/// Base UI owns hover/focus delays, the provider group, the portal, floating
/// positioning (inline `style`/CSS variables), and starting/ending-style motion;
/// those are host concerns. The host also marks its trigger with
/// `data-popup-open` while open. This primitive owns the popup DOM, classes,
/// and `data-open`/`data-side`/`data-align` state; `data-side-offset` carries
/// the requested offset to the host positioning plugin.
#[component]
pub fn TooltipPopupFrame(
    content: Element,
    open: Option<bool>,
    side: Option<TooltipSide>,
    side_offset: Option<u32>,
    motion: Option<TooltipMotion>,
) -> Element {
    if !open.unwrap_or(true) {
        return rsx! {};
    }
    let side = side.unwrap_or_default().as_str();
    let side_offset = side_offset
        .unwrap_or(TOOLTIP_DEFAULT_SIDE_OFFSET)
        .to_string();
    let class_name = tooltip_popup_class(motion.unwrap_or_default());
    rsx! {
        div {
            "data-open": "",
            "data-side": side,
            "data-align": "center",
            "data-side-offset": side_offset,
            role: "presentation",
            div {
                "data-open": "",
                "data-side": side,
                "data-align": "center",
                tabindex: "-1",
                class: class_name,
                {content}
            }
        }
    }
}
