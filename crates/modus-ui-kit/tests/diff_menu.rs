use dioxus::prelude::*;
use modus_ui_kit::{
    DiffMenuActionFrame, DiffMenuChoiceFrame, DiffMenuEmptyFrame, DiffScopeSubmenuTriggerFrame,
    DiffScopeTriggerFrame, DiffToolbarStatsFrame, DiffWorktreeChipFrame, TablerGlyph,
};

#[test]
fn diff_scope_trigger_matches_toolbar_states() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffScopeTriggerFrame {
            label: "Unstaged".to_string(),
            count: 7,
            loading: true,
        }
    });
    assert!(html.contains("flex h-8 shrink-0 items-center gap-2 rounded-md px-2"));
    assert!(html.contains(">Unstaged</span>"));
    assert!(html.contains(">7</span>"));
    assert!(html.contains("tabler-icon-chevron-down text-fg-faint"));
    assert!(html.contains("size-1.5 animate-pulse rounded-full bg-accent"));

    let idle = dioxus_ssr::render_element(rsx! {
        DiffScopeTriggerFrame {
            label: "Staged".to_string(),
            count: 0,
            loading: false,
        }
    });
    assert!(idle.contains(">Staged</span>"));
    assert!(!idle.contains("animate-pulse"));
}

#[test]
fn diff_toolbar_stats_match_react_totals() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffToolbarStatsFrame { added: 12, removed: 3 }
    });
    assert!(html.contains("flex items-center gap-1.5 font-mono text-xs tabular-nums"));
    assert!(html.contains(">+12</span>"));
    assert!(html.contains(">-3</span>"));
}

#[test]
fn diff_worktree_chip_matches_react_chip() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffWorktreeChipFrame {
            branch: "feature/diff".to_string(),
        }
    });
    assert!(html.contains("rounded-full bg-chip px-2 py-1"));
    assert!(html.contains("worktree: feature/diff"));
    assert!(html.contains(">Back</button>"));
}

#[test]
fn diff_menu_rows_match_react_rows() {
    let action = dioxus_ssr::render_element(rsx! {
        DiffMenuActionFrame {
            icon: TablerGlyph::Check,
            shortcut: "Ctrl+R".to_string(),
            "Refresh Changes"
        }
    });
    assert!(action.contains("flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-1.5"));
    assert!(action.contains("tabler-icon-check"));
    assert!(action.contains(">Refresh Changes</span>"));
    assert!(action.contains(">Ctrl+R</span>"));

    let choice = dioxus_ssr::render_element(rsx! {
        DiffMenuChoiceFrame {
            checked: true,
            "Unified"
        }
    });
    assert!(choice.contains("flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5"));
    assert!(choice.contains("tabler-icon-check"));
    assert!(choice.contains("Unified"));

    let unchecked = dioxus_ssr::render_element(rsx! {
        DiffMenuChoiceFrame {
            checked: false,
            "Split"
        }
    });
    assert!(!unchecked.contains("tabler-icon-check"));

    let empty = dioxus_ssr::render_element(rsx! {
        DiffMenuEmptyFrame { "No commits" }
    });
    assert!(empty.contains("px-2.5 py-1.5 text-fg-muted text-xs"));
    assert!(empty.contains("No commits"));
}

#[test]
fn diff_scope_submenu_trigger_matches_react_trigger() {
    let html = dioxus_ssr::render_element(rsx! {
        DiffScopeSubmenuTriggerFrame {
            label: "Commit".to_string(),
            selected: true,
            value: "abc1234".to_string(),
        }
    });
    assert!(html.contains("flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5"));
    assert!(html.contains("tabler-icon-check"));
    assert!(html.contains(">Commit</span>"));
    assert!(html.contains(">abc1234</span>"));
    assert!(html.contains("tabler-icon-chevron-right"));

    let branch = dioxus_ssr::render_element(rsx! {
        DiffScopeSubmenuTriggerFrame {
            label: "Branch".to_string(),
            selected: false,
        }
    });
    assert!(!branch.contains("tabler-icon-check"));
    assert!(branch.contains(">Branch</span>"));
}
