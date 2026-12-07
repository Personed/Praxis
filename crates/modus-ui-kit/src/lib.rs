//! Rust-native UI primitives for Praxis renderer plugins.
//!
//! This crate is the Dioxus counterpart of the smallest React design-system
//! leaves. Components intentionally accept plain data and render semantic HTML;
//! host integration, clipboard actions, tooltips, and motion are supplied by UI
//! contribution plugins rather than hidden inside these primitives.

mod activity_panel;
mod agent_status;
mod ai_suggestions;
mod citation;
mod collapsible;
mod composer_chrome;
mod conversation_message;
mod dictation;
mod diff_commit;
mod diff_menu;
mod diff_preview;
mod diff_rows;
mod diff_states;
mod diff_tool;
mod files_panel;
mod icons;
mod image_viewer;
mod inline_diff;
mod menu;
mod message_queue;
mod morphing_dialog;
mod run_card;
mod select;
mod settings_layout;
mod settings_personalization;
mod settings_simple;
mod shell;
mod tooltip;
mod transition;

use dioxus::prelude::*;

pub use activity_panel::{
    ActivityHistoryControlFrame, ActivityHistoryControlKind, ActivityPanelFrame,
    ActivitySkeletonFrame,
};
pub use agent_status::{
    ChatRunStatusFrame, RetryStatusBarFrame, WorkingSubagentBarFrame, WorkingSubagentRow,
    WorkingText,
};
pub use ai_suggestions::{
    AI_SUGGESTION_STAGGER_MS, AISuggestion, AISuggestions, ai_suggestion_stagger_delays_ms,
};
pub use citation::Citation;
pub use collapsible::{
    COLLAPSIBLE_PANEL_STYLE, Collapsible, CollapsibleContent, CollapsibleMotionFrame,
    CollapsibleTrigger, TRACE_CHEVRON_CLASS, TRACE_CLASS, TRACE_COLLAPSIBLE_CONTENT_CLASS,
    TRACE_COLLAPSIBLE_CONTENT_INNER_CLASS, TRACE_COLLAPSIBLE_TRIGGER_CLASS, TRACE_ICON_CLASS,
    TRACE_LINE_CLASS, Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
    TraceDescription, TraceIcon, TraceLine, TraceStatus, TraceTitle,
};
pub use composer_chrome::{
    COMPOSER_DOCK_CLASS, CONTEXT_TOKEN_CLASS, CONTEXT_TOKEN_REMOVE_CLASS, ComposerDock,
    ComposerRail, ComposerRailReviewButton, ComposerTokenContent, ContextToken, QueuedPromptStrip,
    TOKEN_CONTENT_CLASS,
};
pub use conversation_message::{
    BUBBLE_CLASS, BUBBLE_CONTENT_CLASS, BUBBLE_GROUP_CLASS, Bubble, BubbleContent, BubbleGroup,
    BubbleReactions, BubbleReactionsSide, BubbleVariant, ConversationMessage, MESSAGE_AVATAR_CLASS,
    MESSAGE_CLASS, MESSAGE_CONTENT_CLASS, MESSAGE_FOOTER_CLASS, MESSAGE_GROUP_CLASS,
    MESSAGE_HEADER_CLASS, Message, MessageAlign, MessageAvatar, MessageContent, MessageFooter,
    MessageGroup, MessageHeader, MessageWithHeader,
};
pub use dictation::{
    DICTATION_DUNE_CELL_PX, DICTATION_DUNE_GRAINS_PER_WORD, DICTATION_DUNE_REDUCED_MOTION_LEVEL,
    DictationButton, DictationDune, dictation_dune_target_level,
};
pub use diff_commit::{CommitGraphLane, CommitRowHeaderFrame};
pub use diff_menu::{
    DiffBranchSwitcherTriggerFrame, DiffCommitChoiceContentFrame, DiffCommitLauncherButtonFrame,
    DiffLayoutSubmenuTriggerFrame, DiffMenuActionFrame, DiffMenuChoiceFrame, DiffMenuEmptyFrame,
    DiffOverflowTriggerFrame, DiffScopeSubmenuTriggerFrame, DiffScopeTriggerFrame,
    DiffToolbarIconButtonFrame, DiffToolbarStatsFrame, DiffWhitespaceToggleFrame,
    DiffWorktreeChipFrame,
};
pub use diff_preview::{
    DiffFileNoticeFrame, DiffLargePreviewNoticeFrame, DiffOpenFileButtonFrame,
    DiffPreviewNoticeFrame,
};
pub use diff_rows::{DiffChangeMetaFrame, DiffFileRowHeaderFrame, DiffTreeDirRowFrame};
pub use diff_states::{
    DiffActionErrorFrame, DiffChangesEmptyFrame, DiffMergeWarningFrame, DiffRepositoryEmptyFrame,
};
pub use diff_tool::{DiffToolActionsFrame, DiffToolDeltaFrame, DiffToolHeaderFrame};
pub use files_panel::{
    FileBreadcrumb, FileTreeMessage, FileTreeRow, FileViewerCentered, FileViewerEmpty,
    KeptDraftNotice, UnsavedChangesDialogFrame,
};
pub use icons::{TablerGlyph, TablerIcon};
pub use image_viewer::{
    IMAGE_THUMB_CLASS, IMAGE_VIEWER_ACTION_CLASS, ImageThumbFrame, ImageViewerFrame,
};
pub use inline_diff::{InlineDiffRowFrame, InlineDiffToken, InlineDiffTruncatedFrame};
pub use menu::MenuRow;
pub use message_queue::{
    MESSAGE_QUEUE_CLASS, MessageQueue, QUEUE_ICON_BUTTON_CLASS, QUEUE_ROW_CLASS,
    QUEUE_SEND_NOW_BUTTON_CLASS,
};
pub use morphing_dialog::{
    MORPHING_DIALOG_CLOSE_CLASS, MorphingDialogClose, MorphingDialogFrame, MorphingDialogTitle,
    MorphingDialogTriggerFrame,
};
pub use run_card::{
    ActivityRunCard, RunCard, RunCardAction, RunCardActivityProjection, RunCardButtonDef,
    RunCardButtonSet, RunCardButtonVariant, RunCardColors, RunCardHeadKind, RunCardIcon,
    RunCardLabels, RunCardLogItem, RunCardPermission, RunCardSize, RunCardStatus, RunCardStep,
    RunCardStepState, RunCardView, build_run_card_view, format_run_card_duration,
    format_run_card_time, run_card_button_defs, run_card_height, run_card_live_text,
    run_card_row_label,
};
pub use select::{
    SELECT_CONTROL_GROUP_LABEL_CLASS, SELECT_CONTROL_ITEM_CLASS, SELECT_CONTROL_POPUP_CLASS,
    SELECT_CONTROL_TRIGGER_CLASS, SelectControl, SelectControlGroup, SelectControlOption,
    SelectControlState, select_control_state,
};
pub use settings_layout::{
    ReadOnlyPill, SelectFieldFrame, SettingsFieldFrame, SettingsListFrame, SettingsNotice,
    SettingsNoticeTone, SettingsPageHeader, SettingsRowFrame, SettingsSectionFrame,
    SettingsSegmentedFrame, SettingsSegmentedOption, SwitchControlFrame, ToggleFieldFrame,
};
pub use settings_personalization::{
    PersonalizationActionsFrame, PersonalizationEditorFrame, PersonalizationPanelFrame,
    PersonalizationStatusRowFrame,
};
pub use settings_simple::{
    AskMissingTargetSettingFrame, DefaultModelSettingFrame, LanguageSettingFrame,
};
pub use shell::{
    AppRail, AppShell, AppSidebar, ContextSidebar, GlassMode, MainSurface, ModusBot, NavRail,
    NavRailItem, NavRailReveal, PrimaryDestination, TopBar,
};
pub use tooltip::{
    TOOLTIP_DEFAULT_SIDE_OFFSET, TooltipMotion, TooltipPopupFrame, TooltipSide, tooltip_popup_class,
};
pub use transition::ContentTransitionFrame;

pub(crate) fn joined_class(parts: impl IntoIterator<Item = impl AsRef<str>>) -> String {
    parts
        .into_iter()
        .map(|part| part.as_ref().trim().to_string())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Shared surface color/backdrop primitive; glass is reserved for elevated overlays.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SurfaceTone {
    App,
    Sidebar,
    Main,
    Raised,
    Glass,
}

impl SurfaceTone {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::App => "app",
            Self::Sidebar => "sidebar",
            Self::Main => "main",
            Self::Raised => "raised",
            Self::Glass => "glass",
        }
    }

    pub fn class(self) -> &'static str {
        match self {
            Self::App => "surface-app",
            Self::Sidebar => "surface-sidebar",
            Self::Main => "surface-main",
            Self::Raised => "surface-raised",
            Self::Glass => "surface-glass",
        }
    }
}

/// Shared surface primitive matching `Surface.tsx` semantics.
#[component]
pub fn Surface(children: Element, tone: Option<SurfaceTone>, class: Option<String>) -> Element {
    let tone = tone.unwrap_or(SurfaceTone::Main);
    let class_name = joined_class([
        "modus-surface",
        tone.class(),
        class.as_deref().unwrap_or(""),
    ]);
    rsx! {
        div {
            class: class_name,
            "data-surface": tone.as_str(),
            {children}
        }
    }
}

/// Panel title row with optional trailing actions, matching `PanelHeader`.
#[component]
pub fn PanelHeader(title: String, children: Option<Element>) -> Element {
    rsx! {
        div { class: "flex h-9 shrink-0 items-center justify-between px-3",
            h2 { class: "text-sm font-normal text-fg-subtle", "{title}" }
            if let Some(actions) = children {
                {actions}
            }
        }
    }
}

/// Shared toolbar icon button matching `ToolbarButton.tsx` classes and state.
///
/// Tooltip/portal behavior is intentionally supplied by the host UI plugin;
/// this primitive owns the button semantics, hit area classes, active/disabled
/// visuals, and click event wiring.
#[component]
pub fn ToolbarButton(
    children: Element,
    label: String,
    active: Option<bool>,
    disabled: Option<bool>,
    pressed: Option<bool>,
    onclick: Option<EventHandler<MouseEvent>>,
) -> Element {
    let active = active.unwrap_or(false);
    let disabled = disabled.unwrap_or(false);
    let class_name = joined_class([
        "toolbar-icon-button app-no-drag flex items-center justify-center rounded-md transition-colors hover:bg-hover",
        if active { "bg-active" } else { "" },
        if disabled {
            "cursor-not-allowed opacity-40 hover:bg-transparent"
        } else {
            ""
        },
    ]);
    let click = move |event: MouseEvent| {
        if let Some(handler) = onclick {
            handler.call(event);
        }
    };
    if let Some(pressed) = pressed {
        rsx! {
            button {
                aria_label: label,
                aria_pressed: if pressed { "true" } else { "false" },
                class: class_name,
                "data-active": active.to_string(),
                disabled,
                r#type: "button",
                onclick: click,
                {children}
            }
        }
    } else {
        rsx! {
            button {
                aria_label: label,
                class: class_name,
                "data-active": active.to_string(),
                disabled,
                r#type: "button",
                onclick: click,
                {children}
            }
        }
    }
}

/// Static empty-state content without entrance motion.
///
/// Motion is deliberately a host concern: Dioxus plugins must apply the
/// repository's short fade/rise using their runtime reduced-motion contract.
#[component]
pub fn EmptyStateContent(
    hint: String,
    description: Option<String>,
    compact: Option<bool>,
    class: Option<String>,
    icon: Option<Element>,
    action: Option<Element>,
) -> Element {
    let compact = compact.unwrap_or(false);
    let class_name = joined_class([
        "flex flex-col items-center justify-center text-center",
        if compact {
            "gap-1 px-5 py-10"
        } else {
            "h-full gap-3 px-6"
        },
        class.as_deref().unwrap_or(""),
    ]);
    rsx! {
        div { class: class_name,
            if let Some(icon) = icon {
                span {
                    class: if compact {
                        "flex items-center justify-center text-fg-faint mb-1"
                    } else {
                        "flex items-center justify-center text-fg-faint size-10 rounded-lg bg-chip-faint"
                    },
                    {icon}
                }
            }
            span {
                class: if compact { "text-fg-subtle text-sm" } else { "text-fg-subtle text-xs" },
                "{hint}"
            }
            if let Some(description) = description {
                span {
                    class: if compact {
                        "text-fg-muted text-xs mx-auto mt-1 max-w-[300px]"
                    } else {
                        "text-fg-muted text-xs"
                    },
                    "{description}"
                }
            }
            if let Some(action) = action {
                {action}
            }
        }
    }
}

const SEND_STOP_LAYER: &str = "col-start-1 row-start-1 transition-[opacity,transform] duration-(--motion-duration-slow) ease-standard motion-reduce:transition-reduced-fade motion-reduce:scale-100";

/// Streaming caret glyph. Host plugins control activation; idle renders an empty fragment.
#[component]
pub fn StreamingCaret(active: bool, class: Option<String>) -> Element {
    if !active {
        return rsx! {};
    }
    let class_name = joined_class(["streaming-caret", class.as_deref().unwrap_or("")]);
    rsx! {
        span { aria_hidden: "true", class: class_name, "▏" }
    }
}

/// Composer send/stop icon with the two glyphs sharing one grid slot.
///
/// The SVG paths mirror the Tabler arrow-up and filled stop glyphs used by the
/// React implementation; cross-fade/scale classes and reduced-motion behavior
/// stay identical. Host plugins only supply sizing through `class`.
#[component]
pub fn SendStopIcon(busy: bool, class: Option<String>) -> Element {
    let class_name = joined_class([
        "inline-grid place-items-center",
        class.as_deref().unwrap_or(""),
    ]);
    let send_classes = joined_class([
        SEND_STOP_LAYER,
        if busy {
            "scale-50 opacity-0"
        } else {
            "scale-100 opacity-100"
        },
    ]);
    let stop_classes = joined_class([
        SEND_STOP_LAYER,
        "p-[12%]",
        if busy {
            "scale-100 opacity-100"
        } else {
            "scale-50 opacity-0"
        },
    ]);
    rsx! {
        span { aria_hidden: "true", class: class_name,
            svg {
                "aria-hidden": "true",
                class: send_classes,
                "data-icon": "send",
                "data-visible": if busy { "false" } else { "true" },
                fill: "none",
                height: "100%",
                stroke: "currentColor",
                stroke_linecap: "round",
                stroke_linejoin: "round",
                stroke_width: "2.2",
                view_box: "0 0 24 24",
                width: "100%",
                xmlns: "http://www.w3.org/2000/svg",
                path { d: "M12 5v14" }
                path { d: "m18 11-6-6" }
                path { d: "m6 11 6-6" }
            }
            svg {
                "aria-hidden": "true",
                class: stop_classes,
                "data-icon": "stop",
                "data-visible": if busy { "true" } else { "false" },
                fill: "currentColor",
                height: "100%",
                view_box: "0 0 24 24",
                width: "100%",
                xmlns: "http://www.w3.org/2000/svg",
                path { d: "M7 7h10v10H7z" }
            }
        }
    }
}

/// Centered Modus loading mark used by shell fallbacks.
#[component]
pub fn ModusLoadingMark() -> Element {
    rsx! {
        div { aria_label: "Loading Modus", class: "modus-loading-mark", role: "img" }
    }
}

/// Full-surface centered loading fallback.
#[component]
pub fn ModusLoadingFallback() -> Element {
    rsx! {
        div { class: "modus-loading-fallback flex h-full min-h-0 min-w-0 flex-1 items-center justify-center",
            ModusLoadingMark {}
        }
    }
}

/// Visual copy-button primitive. Clipboard writes and the copied timer are host/plugin concerns.
#[component]
pub fn CopyButton(
    label: Option<String>,
    class: Option<String>,
    copied: bool,
    onclick: Option<EventHandler<MouseEvent>>,
) -> Element {
    let class_name = joined_class([
        "copy-button relative flex size-6 items-center justify-center rounded-md text-fg-faint hover:bg-hover hover:text-fg-muted",
        class.as_deref().unwrap_or(""),
    ]);
    let click = move |event: MouseEvent| {
        if let Some(handler) = onclick {
            handler.call(event);
        }
    };
    rsx! {
        button {
            aria_label: label.unwrap_or_else(|| "Copy".to_string()),
            class: class_name,
            "data-copied": if copied { "true" },
            r#type: "button",
            onclick: click,
            svg {
                "aria-hidden": "true",
                class: "copy-button-icon copy-button-idle",
                fill: "none",
                height: "13",
                stroke: "currentColor",
                stroke_linecap: "round",
                stroke_linejoin: "round",
                stroke_width: "1.8",
                view_box: "0 0 24 24",
                width: "13",
                xmlns: "http://www.w3.org/2000/svg",
                path { d: "M7 7m0 2.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z" }
                path { d: "M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1" }
            }
            svg {
                "aria-hidden": "true",
                class: "copy-button-icon copy-button-done",
                fill: "none",
                height: "13",
                stroke: "currentColor",
                stroke_linecap: "round",
                stroke_linejoin: "round",
                stroke_width: "1.9",
                view_box: "0 0 24 24",
                width: "13",
                xmlns: "http://www.w3.org/2000/svg",
                path { d: "m5 12 5 5 10-10" }
            }
        }
    }
}

/// Read-only task checkbox glyph. Interactive state transitions are supplied by the host.
#[component]
pub fn TaskCheck(
    checked: bool,
    aria_label: String,
    class: Option<String>,
    size: Option<u32>,
    pop: Option<bool>,
    reduced_motion: Option<bool>,
) -> Element {
    let size = size.unwrap_or(16);
    let pop = pop.unwrap_or(false);
    let reduced_motion = reduced_motion.unwrap_or(false);
    let class_name = joined_class(["task-check", class.as_deref().unwrap_or("")]);
    let style = format!("width:{size}px;height:{size}px");
    let svg_size = size.to_string();
    rsx! {
        span {
            aria_label,
            class: class_name,
            "data-pop": if pop { "" },
            "data-reduced-motion": if reduced_motion { "" },
            "data-state": if checked { "checked" } else { "unchecked" },
            role: "img",
            style,
            svg {
                "aria-hidden": "true",
                fill: "none",
                height: svg_size.clone(),
                view_box: "0 0 16 16",
                width: svg_size,
                xmlns: "http://www.w3.org/2000/svg",
                rect { class: "task-check__box", height: "13.5", rx: "3.5", width: "13.5", x: "1.25", y: "1.25" }
                if checked {
                    path { class: "task-check__mark", d: "M4.6 8.3 7 10.6l4.4-5", path_length: "1" }
                }
            }
        }
    }
}

/// Thin running indicator along the composer's top edge.
#[component]
pub fn ComposerRunningSweep() -> Element {
    rsx! {
        span {
            aria_hidden: "true",
            class: "composer-running-sweep",
            "data-composer-running": "",
        }
    }
}

/// One-shot/static timeline reveal wrapper. Runtime enter/exit animation is host
/// motion; the DOM contract distinguishes blocks that arrived live from durable blocks.
#[component]
pub fn RevealOnMount(children: Element, animate: bool, class: Option<String>) -> Element {
    let mode = if animate { "enter" } else { "static" };
    rsx! {
        div { class, "data-reveal": mode, {children} }
    }
}

fn vortex_inner_html() -> String {
    let mut inner = String::from(
        r#"<title>Vortex</title><defs><circle id="vortex-b" opacity="0.08" r="2.4" fill="currentColor"></circle><circle id="vortex-l" r="3.1"></circle></defs><style>
        .vortex-mark .vl {
          fill: currentColor;
          opacity: 0;
          animation: vortex-mark-k 2400ms linear infinite both;
        }
        @keyframes vortex-mark-k {
          0% { opacity: 0; }
          4% { opacity: 0.85; }
          26% { opacity: 0.08; }
          100% { opacity: 0; }
        }
        @keyframes vortex-mark-breathe {
          0%, 100% { opacity: 0.25; }
          50% { opacity: 0.6; }
        }
        @media (prefers-reduced-motion: reduce) {
          .vortex-mark .vl { animation-name: vortex-mark-breathe; animation-timing-function: ease-in-out; animation-delay: 0ms !important; }
        }
        .vortex-mark .d00, .vortex-mark .d11, .vortex-mark .d22 { animation-delay: 0ms; }
        .vortex-mark .d01 { animation-delay: 150ms; }
        .vortex-mark .d02, .vortex-mark .d21 { animation-delay: 300ms; }
        .vortex-mark .d03 { animation-delay: 450ms; }
        .vortex-mark .d04, .vortex-mark .d31 { animation-delay: 600ms; }
        .vortex-mark .d10 { animation-delay: 2250ms; }
        .vortex-mark .d12, .vortex-mark .d20 { animation-delay: 2100ms; }
        .vortex-mark .d13, .vortex-mark .d40 { animation-delay: 1800ms; }
        .vortex-mark .d14 { animation-delay: 750ms; }
        .vortex-mark .d23, .vortex-mark .d42 { animation-delay: 1500ms; }
        .vortex-mark .d24, .vortex-mark .d32 { animation-delay: 900ms; }
        .vortex-mark .d30 { animation-delay: 1950ms; }
        .vortex-mark .d33, .vortex-mark .d44 { animation-delay: 1200ms; }
        .vortex-mark .d34 { animation-delay: 1050ms; }
        .vortex-mark .d41 { animation-delay: 1650ms; }
        .vortex-mark .d43 { animation-delay: 1350ms; }
      </style>"#,
    );
    for y in [6, 17, 28, 39, 50] {
        for x in [6, 17, 28, 39, 50] {
            inner.push_str(&format!(
                r##"<use href="#vortex-b" x="{x}" y="{y}"></use>"##
            ));
        }
    }
    const DOTS: [(&str, u8, u8); 25] = [
        ("d00", 6, 6),
        ("d01", 17, 6),
        ("d02", 28, 6),
        ("d03", 39, 6),
        ("d04", 50, 6),
        ("d10", 6, 17),
        ("d11", 17, 17),
        ("d12", 28, 17),
        ("d13", 39, 17),
        ("d14", 50, 17),
        ("d20", 6, 28),
        ("d21", 17, 28),
        ("d22", 28, 28),
        ("d23", 39, 28),
        ("d24", 50, 28),
        ("d30", 6, 39),
        ("d31", 17, 39),
        ("d32", 28, 39),
        ("d33", 39, 39),
        ("d34", 50, 39),
        ("d40", 6, 50),
        ("d41", 17, 50),
        ("d42", 28, 50),
        ("d43", 39, 50),
        ("d44", 50, 50),
    ];
    for (delay, x, y) in DOTS {
        inner.push_str(&format!(
            r##"<use class="vl {delay}" href="#vortex-l" x="{x}" y="{y}"></use>"##
        ));
    }
    inner
}

/// Counter-rotating dot-grid loader for subagent rows.
#[component]
pub fn VortexMark(class: Option<String>) -> Element {
    let class_name = joined_class(["vortex-mark text-fg", class.as_deref().unwrap_or("")]);
    let inner = vortex_inner_html();
    rsx! {
        svg {
            "aria-hidden": "true",
            class: class_name,
            dangerous_inner_html: inner,
            role: "img",
            view_box: "0 0 56 56",
        }
    }
}

/// Presence states for compact agent activity markers.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AgentPresenceState {
    Idle,
    Queued,
    Working,
    Waiting,
    Archived,
}

impl AgentPresenceState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Queued => "queued",
            Self::Working => "working",
            Self::Waiting => "waiting",
            Self::Archived => "archived",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Idle => "Idle",
            Self::Queued => "Queued",
            Self::Working => "Working",
            Self::Waiting => "Waiting for you",
            Self::Archived => "Archived",
        }
    }

    fn class(self) -> &'static str {
        match self {
            Self::Idle => "bg-fg-faint",
            Self::Queued => "bg-focus-ring-soft",
            Self::Working => "bg-success animate-pulse",
            Self::Waiting => "bg-amber-400 animate-pulse",
            Self::Archived => "bg-fg-faint/60",
        }
    }
}

/// Compact presence marker matching `AgentPresenceDot`.
///
/// Activity states use opacity-only pulsing, which is also valid under reduced
/// motion; live animation delivery remains a host CSS concern.
#[component]
pub fn AgentPresenceDot(state: AgentPresenceState, class: Option<String>) -> Element {
    let class_name = joined_class([
        "size-2 shrink-0 rounded-full",
        state.class(),
        class.as_deref().unwrap_or(""),
    ]);
    rsx! {
        span {
            aria_hidden: "true",
            class: class_name,
            "data-presence": state.as_str(),
            title: state.label(),
        }
    }
}

/// Initial SSR state of the animated `ThinkingStates` label swapper.
///
/// React owns queued label transitions after hydration. This Rust primitive
/// preserves the stable DOM geometry, shimmer/swap CSS variables, accessible
/// hiding, and longest-label sizer contract for the currently shown label.
#[component]
pub fn ThinkingStates(
    label: String,
    class: Option<String>,
    reduced_motion: Option<bool>,
) -> Element {
    let swap_ms = if reduced_motion.unwrap_or(false) {
        120
    } else {
        160
    };
    let class_name = joined_class(["t-think", class.as_deref().unwrap_or("")]);
    let style = format!(
        "--think-swap:{swap_ms}ms;--think-distance:8px;--think-blur:2px;--think-shimmer:2s"
    );
    rsx! {
        span {
            aria_hidden: "true",
            class: class_name,
            style: style,
            span { class: "t-think-sizer", "{label}" }
            span { class: "t-think-text", "data-text": label.clone(), "{label}" }
        }
    }
}

/// `12.3s` under a minute, `1m 05.0s` from a minute on.
pub fn format_work_elapsed(seconds: f64) -> String {
    let tenths = (seconds.max(0.0) * 10.0).round() as i64;
    if tenths < 600 {
        return format!("{:.1}s", tenths as f64 / 10.0);
    }
    let minutes = tenths / 600;
    let rest = (tenths - minutes * 600) as f64 / 10.0;
    format!("{minutes}m {rest:04.1}s")
}

fn optional_px(value: f64) -> String {
    if value.fract() == 0.0 {
        format!("{}px", value as i64)
    } else {
        format!("{value}px")
    }
}

/// Initial SSR state of the agent working/done status line.
///
/// The React component owns disclosure toggling and live timer ticks after
/// hydration; this primitive owns the stable crossfade layers, announcement,
/// disclosure semantics, step list, icons, and initial open state.
#[component]
pub fn WorkStatusLine(
    working: bool,
    label: Option<String>,
    done_label: Option<String>,
    steps: Option<Vec<String>>,
    collapsible: Option<bool>,
    default_open: Option<bool>,
    show_timer: Option<bool>,
    elapsed: Option<f64>,
    shimmer: Option<bool>,
    font_size: Option<f64>,
    color: Option<String>,
    class: Option<String>,
    reduced_motion: Option<bool>,
    list_id: Option<String>,
) -> Element {
    let label = label.unwrap_or_else(|| "Working…".to_string());
    let done_label = done_label.unwrap_or_else(|| "Done".to_string());
    let steps = steps.unwrap_or_default();
    let collapsible = collapsible.unwrap_or(true);
    let open = default_open.unwrap_or(false);
    let reduced_motion = reduced_motion.unwrap_or(false);
    let font_size_value = font_size.unwrap_or(13.0);
    let timer = if !working && show_timer.unwrap_or(false) {
        elapsed.map(format_work_elapsed)
    } else {
        None
    };
    let done_text = timer
        .as_ref()
        .map(|timer| format!("{done_label} {timer}"))
        .unwrap_or(done_label);
    let announcement = if working {
        label.clone()
    } else {
        done_text.clone()
    };
    let disclosure = collapsible && !steps.is_empty() && !working;
    let glyph_size = (font_size_value * 1.05).round() as i64;
    let mut style_parts = Vec::new();
    if let Some(font_size) = font_size {
        style_parts.push(format!("font-size:{}", optional_px(font_size)));
    }
    if let Some(color) = color {
        style_parts.push(format!("color:{color}"));
    }
    let style = style_parts.join(";");
    let class_name = joined_class(["work-status-line", class.as_deref().unwrap_or("")]);
    let list_id = list_id.unwrap_or_else(|| "work-status-line-steps".to_string());

    let working_label = if shimmer.unwrap_or(true) {
        rsx! {
            WorkingText {
                class: "text-inherit".to_string(),
                reduced_motion,
                text: label.clone(),
            }
        }
    } else {
        rsx! { "{label}" }
    };

    let labels = rsx! {
        span { class: "work-status-line__labels",
            "data-reduced": if reduced_motion { "" },
            span {
                class: "work-status-line__label",
                "data-layer": "working",
                "data-visible": if working { "true" } else { "false" },
                aria_hidden: if !working { "true" },
                {working_label}
            }
            span {
                class: "work-status-line__label",
                "data-layer": "done",
                "data-visible": if working { "false" } else { "true" },
                aria_hidden: if working { "true" },
                "{done_text}"
            }
        }
    };
    let glyph = rsx! {
        svg {
            "aria-hidden": "true",
            class: "work-status-line__glyph",
            fill: "none",
            height: glyph_size.to_string(),
            stroke: "currentColor",
            stroke_linecap: "round",
            stroke_linejoin: "round",
            stroke_width: "1.7",
            view_box: "0 0 24 24",
            width: glyph_size.to_string(),
            xmlns: "http://www.w3.org/2000/svg",
            "data-working": if working { "" },
            path { d: "M16 18a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2m0 -12a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2m-7 12a6 6 0 0 1 6 -6a6 6 0 0 1 -6 -6a6 6 0 0 1 -6 6a6 6 0 0 1 6 6" }
        }
    };

    rsx! {
        div {
            class: class_name,
            "data-state": if working { "working" } else { "done" },
            style: if !style.is_empty() { style },
            if disclosure {
                button {
                    aria_controls: list_id.clone(),
                    aria_expanded: if open { "true" } else { "false" },
                    class: "work-status-line__row work-status-line__toggle",
                    r#type: "button",
                    {glyph}
                    {labels}
                    svg {
                        "aria-hidden": "true",
                        class: "work-status-line__chevron",
                        fill: "none",
                        height: "12",
                        stroke: "currentColor",
                        stroke_linecap: "round",
                        stroke_linejoin: "round",
                        stroke_width: "1.8",
                        view_box: "0 0 24 24",
                        width: "12",
                        xmlns: "http://www.w3.org/2000/svg",
                        "data-open": if open { "" },
                        path { d: "M9 6l6 6l-6 6" }
                    }
                }
            } else {
                div { class: "work-status-line__row",
                    {glyph}
                    {labels}
                }
            }
            if disclosure {
                ol {
                    class: "work-status-line__steps",
                    hidden: if !open { true },
                    id: list_id,
                    for step in steps {
                        li { "{step}" }
                    }
                }
            }
            span { class: "sr-only", role: "status", "{announcement}" }
        }
    }
}

/// Compact context-fill donut shared by composer and session-title chrome.
#[component]
pub fn ContextUsageRing(percent: Option<f64>) -> Element {
    let stroke_width = 1.8_f64;
    let center = 8.0_f64;
    let radius = center - stroke_width / 2.0;
    let circumference = 2.0 * std::f64::consts::PI * radius;
    let known = percent.is_some();
    let offset = circumference * (1.0 - modus_ui_contracts::clamp_percent(percent) / 100.0);
    let progress_class = joined_class([
        "transition-[stroke-dashoffset] duration-(--motion-duration-emphasized) ease-standard",
        if known { "" } else { "opacity-0" },
    ]);
    let center_text = center.to_string();
    let radius_text = radius.to_string();
    let stroke_width_text = stroke_width.to_string();
    let circumference_text = circumference.to_string();
    let offset_text = offset.to_string();
    rsx! {
        svg {
            "aria-hidden": "true",
            class: "-rotate-90 shrink-0",
            fill: "none",
            height: "15",
            view_box: "0 0 16 16",
            width: "15",
            xmlns: "http://www.w3.org/2000/svg",
            circle {
                cx: center_text.clone(),
                cy: center_text.clone(),
                r: radius_text.clone(),
                stroke: "var(--color-hairline-strong)",
                stroke_width: stroke_width_text.clone(),
            }
            circle {
                cx: center_text.clone(),
                cy: center_text,
                r: radius_text,
                stroke: "currentColor",
                stroke_dasharray: circumference_text,
                stroke_dashoffset: offset_text,
                stroke_width: stroke_width_text,
                class: progress_class,
            }
        }
    }
}
