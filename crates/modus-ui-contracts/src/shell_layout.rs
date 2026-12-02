//! Shell layout geometry shared by `components/shell/AppSidebar.tsx`,
//! `components/shell/AppRail.tsx`, and `components/ui/NavRail.tsx`.

use serde::{Deserialize, Serialize};

/// Width of the legacy primary icon rail (`APP_RAIL_WIDTH`).
pub const APP_RAIL_WIDTH: u32 = 68;
/// Icon-only navigation rail width (`NAV_RAIL_COLLAPSED_WIDTH`).
pub const NAV_RAIL_COLLAPSED_WIDTH: u32 = 68;
/// Expanded navigation rail width (`NAV_RAIL_EXPANDED_WIDTH`).
pub const NAV_RAIL_EXPANDED_WIDTH: u32 = 260;
/// Viewport query that turns the rail into a menu button plus overlay sheet.
pub const NAV_RAIL_COMPACT_QUERY: &str = "(max-width: 640px)";
/// Storage key of the saved sidebar pin choice (`SIDEBAR_PINNED_KEY`).
pub const SIDEBAR_PINNED_KEY: &str = "modus.sidebar.pinned";

/// Width the layout reserves for the floating sidebar plus its 12px gutters; an unpinned hover never reflows main.
pub fn app_sidebar_reserved_width(pinned: bool) -> u32 {
    if pinned {
        NAV_RAIL_EXPANDED_WIDTH + 24
    } else {
        NAV_RAIL_COLLAPSED_WIDTH + 24
    }
}

/// Saved pin choice; anything but the exact string `"true"` starts collapsed.
pub fn parse_sidebar_pinned(stored: Option<&str>) -> bool {
    stored == Some("true")
}

/// Stored representation of a pin choice.
pub fn serialize_sidebar_pinned(pinned: bool) -> &'static str {
    if pinned { "true" } else { "false" }
}

/// Expansion reasons tracked by the host rail runtime.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct NavRailInput {
    pub pinned: bool,
    /// Narrow viewport (`NAV_RAIL_COMPACT_QUERY` matches).
    pub compact: bool,
    pub sheet_open: bool,
    pub pointer_inside: bool,
    pub keyboard_focus: bool,
    /// Any hold (open row menu, chat drag) is active.
    pub held: bool,
}

/// Settled rail layout derived from [`NavRailInput`].
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NavRailLayout {
    /// The `<nav>` landmark is in the DOM (compact rails mount it only in the open sheet).
    pub nav_mounted: bool,
    pub expanded: bool,
    pub overlay: bool,
    /// Unpinned desktop rail floats over main (`absolute inset-y-0 left-0 z-40`).
    pub floating: bool,
    /// Animated `<nav>` width in px.
    pub width: u32,
}

pub fn nav_rail_layout(input: NavRailInput) -> NavRailLayout {
    let expanded = if input.compact {
        input.sheet_open
    } else {
        input.pinned || input.pointer_inside || input.keyboard_focus || input.held
    };
    let overlay = if input.compact {
        input.sheet_open
    } else {
        !input.pinned && expanded
    };
    NavRailLayout {
        nav_mounted: !input.compact || input.sheet_open,
        expanded,
        overlay,
        floating: !input.compact && !input.pinned,
        width: if input.compact || expanded {
            NAV_RAIL_EXPANDED_WIDTH
        } else {
            NAV_RAIL_COLLAPSED_WIDTH
        },
    }
}
