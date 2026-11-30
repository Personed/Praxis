//! Controlled Dioxus counterpart of `components/ui/run-card.tsx`.
//!
//! The React card owns a single requestAnimationFrame loop that drives its
//! springs, tweens, spinner, local timer, title blur-in, row slide-out and the
//! uncontrolled demo engine. None of that is representable without a host
//! clock, so this module renders the *settled* controlled frame: the exact
//! frame React draws on first mount (every spring jumped to its target) and on
//! every frame under `prefers-reduced-motion`. Hosts keep ownership of:
//!
//! - the rAF loop, springs, blur/opacity tweens, sheen, digit roll and spinner
//!   rotation (`data-motion="animated"` marks frames the host may animate);
//! - the local elapsed counter when `elapsed` is not supplied, and the
//!   "measured" durations React derives from when a step was first seen;
//! - DOM measurement: `size: Fit` container scaling (ResizeObserver) and
//!   button label widths (the hidden measurer); SSR uses React's pre-measure
//!   fallbacks (scale 1, `label.length * 6.2` units);
//! - IntersectionObserver/visibility pausing, the delayed button reveal after a
//!   run starts, and `onStatusChange` (a post-render effect);
//! - the uncontrolled `autoPlay`/`loop` demo run (`SAMPLE_STEPS`).
//!
//! The activity projection itself lives in
//! [`modus_ui_contracts::project_activity_run_card`]; this module only maps
//! its JSON output into typed steps.

use dioxus::prelude::*;

/// Where the whole run stands.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunCardStatus {
    Idle,
    Running,
    Paused,
    Asking,
    Finished,
    Stopped,
}

impl RunCardStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Running => "running",
            Self::Paused => "paused",
            Self::Asking => "asking",
            Self::Finished => "finished",
            Self::Stopped => "stopped",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "idle" => Self::Idle,
            "running" => Self::Running,
            "paused" => Self::Paused,
            "asking" => Self::Asking,
            "finished" => Self::Finished,
            "stopped" => Self::Stopped,
            _ => return None,
        })
    }
}

/// Where one step stands.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunCardStepState {
    Pending,
    Running,
    Done,
    Skipped,
    Failed,
}

impl RunCardStepState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Running => "running",
            Self::Done => "done",
            Self::Skipped => "skipped",
            Self::Failed => "failed",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "pending" => Self::Pending,
            "running" => Self::Running,
            "done" => Self::Done,
            "skipped" => Self::Skipped,
            "failed" => Self::Failed,
            _ => return None,
        })
    }

    fn is_logged(self) -> bool {
        matches!(self, Self::Done | Self::Skipped | Self::Failed)
    }
}

/// Names of the small line icons the card draws itself.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum RunCardIcon {
    Package,
    File,
    Lock,
    Flask,
    Globe,
    Search,
    Pencil,
    Terminal,
    Folder,
    Cloud,
    Chat,
    Spark,
    #[default]
    None,
}

impl RunCardIcon {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Package => "package",
            Self::File => "file",
            Self::Lock => "lock",
            Self::Flask => "flask",
            Self::Globe => "globe",
            Self::Search => "search",
            Self::Pencil => "pencil",
            Self::Terminal => "terminal",
            Self::Folder => "folder",
            Self::Cloud => "cloud",
            Self::Chat => "chat",
            Self::Spark => "spark",
            Self::None => "none",
        }
    }

    /// Unknown names draw no icon, like a missing `ICON_PATHS` entry.
    pub fn parse(value: &str) -> Self {
        match value {
            "package" => Self::Package,
            "file" => Self::File,
            "lock" => Self::Lock,
            "flask" => Self::Flask,
            "globe" => Self::Globe,
            "search" => Self::Search,
            "pencil" => Self::Pencil,
            "terminal" => Self::Terminal,
            "folder" => Self::Folder,
            "cloud" => Self::Cloud,
            "chat" => Self::Chat,
            "spark" => Self::Spark,
            _ => Self::None,
        }
    }
}

/// One step of the run.
#[derive(Clone, Debug, PartialEq)]
pub struct RunCardStep {
    pub id: String,
    pub title: String,
    pub icon: RunCardIcon,
    pub state: Option<RunCardStepState>,
    /// Seconds the step took, shown in the log.
    pub duration: Option<f64>,
    /// Per-step pending question used when the controlled `ask` is empty.
    pub ask: Option<String>,
}

impl RunCardStep {
    pub fn new(id: impl Into<String>, title: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            icon: RunCardIcon::None,
            state: None,
            duration: None,
            ask: None,
        }
    }

    pub fn icon(mut self, icon: RunCardIcon) -> Self {
        self.icon = icon;
        self
    }

    pub fn state(mut self, state: RunCardStepState) -> Self {
        self.state = Some(state);
        self
    }

    pub fn duration(mut self, seconds: f64) -> Self {
        self.duration = Some(seconds);
        self
    }

    pub fn ask(mut self, question: impl Into<String>) -> Self {
        self.ask = Some(question.into());
        self
    }
}

/// Every visible word on the card.
#[derive(Clone, Debug, PartialEq)]
pub struct RunCardLabels {
    pub idle: String,
    pub finished: String,
    pub stopped: String,
    pub pause: String,
    pub resume: String,
    pub stop: String,
    pub allow: String,
    pub deny: String,
    pub review: String,
    pub rerun: String,
    pub skipped: String,
}

impl Default for RunCardLabels {
    fn default() -> Self {
        Self {
            idle: "Ready to start".to_string(),
            finished: "Finished".to_string(),
            stopped: "Stopped".to_string(),
            pause: "Pause".to_string(),
            resume: "Resume".to_string(),
            stop: "Stop".to_string(),
            allow: "Allow".to_string(),
            deny: "Not now".to_string(),
            review: "Review".to_string(),
            rerun: "Run again".to_string(),
            skipped: "skipped".to_string(),
        }
    }
}

/// Custom colours of the card; any CSS colour or `var(...)` token.
#[derive(Clone, Debug, PartialEq)]
pub struct RunCardColors {
    pub background: String,
    pub border: String,
    pub surface: String,
    pub idle_surface: String,
    pub color: String,
    pub muted: String,
    pub icon_color: String,
    pub accent: String,
    pub accent_text: String,
    pub secondary: String,
    pub danger: String,
    pub danger_surface: String,
    pub ask_surface: String,
    pub ask_color: String,
    pub success: String,
    pub success_text: String,
}

impl Default for RunCardColors {
    fn default() -> Self {
        Self {
            background: "#fdfdfd".to_string(),
            border: "#e6e5e2".to_string(),
            surface: "#e5e4de".to_string(),
            idle_surface: "#edece8".to_string(),
            color: "#181713".to_string(),
            muted: "#7a7875".to_string(),
            icon_color: "#82807c".to_string(),
            accent: "#181713".to_string(),
            accent_text: "#ffffff".to_string(),
            secondary: "#edece8".to_string(),
            danger: "#dc3c4e".to_string(),
            danger_surface: "#fae8e7".to_string(),
            ask_surface: "#fdeee6".to_string(),
            ask_color: "#dc7440".to_string(),
            success: "#1cb056".to_string(),
            success_text: "#ffffff".to_string(),
        }
    }
}

impl RunCardColors {
    /// Theme-token palette used by the activity timeline slot.
    pub fn activity_tokens() -> Self {
        Self {
            background: "var(--color-card)".to_string(),
            border: "var(--color-hairline)".to_string(),
            surface: "var(--color-chip)".to_string(),
            idle_surface: "var(--color-chip)".to_string(),
            color: "var(--color-fg)".to_string(),
            muted: "var(--color-fg-muted)".to_string(),
            icon_color: "var(--color-icon-muted)".to_string(),
            accent: "var(--color-accent)".to_string(),
            accent_text: "var(--color-on-accent)".to_string(),
            secondary: "var(--color-chip)".to_string(),
            danger: "var(--color-danger)".to_string(),
            danger_surface: "var(--color-chip)".to_string(),
            ask_surface: "var(--color-chip)".to_string(),
            ask_color: "var(--color-dialog-warning)".to_string(),
            success: "var(--color-success)".to_string(),
            success_text: "var(--color-on-accent)".to_string(),
        }
    }
}

/// `Fit` scales to the container (host-measured); `Scale(1.0)` is a 260 px card.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum RunCardSize {
    #[default]
    Fit,
    Scale(f64),
}

/// Typed view of the `project_activity_run_card` JSON output.
#[derive(Clone, Debug, PartialEq)]
pub struct RunCardActivityProjection {
    pub current: Option<String>,
    pub elapsed: f64,
    pub started_at: f64,
    pub steps: Vec<RunCardStep>,
}

impl RunCardActivityProjection {
    /// Runs the shared contract projection over opaque timeline blocks.
    pub fn from_blocks(blocks: &[serde_json::Value], now: f64) -> Option<Self> {
        modus_ui_contracts::project_activity_run_card(blocks, now)
            .as_ref()
            .and_then(Self::from_value)
    }

    pub fn from_value(value: &serde_json::Value) -> Option<Self> {
        let text = |item: &serde_json::Value, key: &str| {
            item.get(key)
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
        };
        let steps = value
            .get("steps")?
            .as_array()?
            .iter()
            .map(|step| RunCardStep {
                id: text(step, "id").unwrap_or_default(),
                title: text(step, "title").unwrap_or_default(),
                icon: RunCardIcon::parse(&text(step, "icon").unwrap_or_default()),
                state: text(step, "state").and_then(|state| RunCardStepState::parse(&state)),
                duration: step.get("duration").and_then(serde_json::Value::as_f64),
                ask: text(step, "ask"),
            })
            .collect();
        Some(Self {
            current: text(value, "current"),
            elapsed: value
                .get("elapsed")
                .and_then(serde_json::Value::as_f64)
                .unwrap_or(0.0),
            started_at: value
                .get("startedAt")
                .and_then(serde_json::Value::as_f64)
                .unwrap_or(0.0),
            steps,
        })
    }
}

/// Header variant derived from the controlled status.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunCardHeadKind {
    Idle,
    Run,
    Paused,
    Ask,
    Done,
    Stopped,
}

impl RunCardHeadKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Run => "run",
            Self::Paused => "paused",
            Self::Ask => "ask",
            Self::Done => "done",
            Self::Stopped => "stopped",
        }
    }
}

/// Which pair of action buttons the card shows.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunCardButtonSet {
    None,
    Run,
    Paused,
    Ask,
    Done,
}

impl RunCardButtonSet {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Run => "run",
            Self::Paused => "paused",
            Self::Ask => "ask",
            Self::Done => "done",
        }
    }
}

/// Button actions, keyed like the React `press` switch.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunCardAction {
    Pause,
    Resume,
    Stop,
    Allow,
    Deny,
    Review,
    Rerun,
}

impl RunCardAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pause => "pause",
            Self::Resume => "resume",
            Self::Stop => "stop",
            Self::Allow => "allow",
            Self::Deny => "deny",
            Self::Review => "review",
            Self::Rerun => "rerun",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunCardButtonVariant {
    Primary,
    Secondary,
    Danger,
}

impl RunCardButtonVariant {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Primary => "primary",
            Self::Secondary => "secondary",
            Self::Danger => "danger",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunCardButtonDef {
    pub action: RunCardAction,
    pub label: String,
    pub icon: &'static str,
    pub variant: RunCardButtonVariant,
}

/// Button pair for a set; `None` falls back to the Pause/Stop pair like React.
pub fn run_card_button_defs(
    set: RunCardButtonSet,
    labels: &RunCardLabels,
) -> [RunCardButtonDef; 2] {
    use RunCardAction as A;
    use RunCardButtonVariant as V;
    let def = |action, label: &String, icon, variant| RunCardButtonDef {
        action,
        label: label.clone(),
        icon,
        variant,
    };
    match set {
        RunCardButtonSet::Ask => [
            def(A::Allow, &labels.allow, "check", V::Primary),
            def(A::Deny, &labels.deny, "x", V::Secondary),
        ],
        RunCardButtonSet::Done => [
            def(A::Review, &labels.review, "arrow", V::Primary),
            def(A::Rerun, &labels.rerun, "refresh", V::Secondary),
        ],
        RunCardButtonSet::Paused => [
            def(A::Resume, &labels.resume, "play", V::Secondary),
            def(A::Stop, &labels.stop, "stop", V::Danger),
        ],
        RunCardButtonSet::None | RunCardButtonSet::Run => [
            def(A::Pause, &labels.pause, "pause", V::Secondary),
            def(A::Stop, &labels.stop, "stop", V::Danger),
        ],
    }
}

/// One finished step listed in the log.
#[derive(Clone, Debug, PartialEq)]
pub struct RunCardLogItem {
    pub id: String,
    pub title: String,
    pub icon: RunCardIcon,
    pub duration: Option<f64>,
    pub state: RunCardStepState,
}

/// Port of the React `buildView` derivation for the controlled card.
#[derive(Clone, Debug, PartialEq)]
pub struct RunCardView {
    pub status: RunCardStatus,
    pub head_key: String,
    pub head_kind: RunCardHeadKind,
    pub head_text: String,
    pub head_step: Option<String>,
    pub log: Vec<RunCardLogItem>,
    pub buttons: RunCardButtonSet,
    pub timer: f64,
    pub question: String,
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.filter(|text| !text.is_empty())
}

/// Derives the header, log and button set from controlled props.
///
/// React also fills missing durations from host-measured step timings; those
/// are clock-bound, so only supplied `duration` values reach the log here.
#[allow(clippy::too_many_arguments)]
pub fn build_run_card_view(
    steps: &[RunCardStep],
    status: RunCardStatus,
    current: Option<&str>,
    ask: Option<&str>,
    timer: f64,
    labels: &RunCardLabels,
    result: &str,
    show_controls: bool,
) -> RunCardView {
    let log: Vec<RunCardLogItem> = if status == RunCardStatus::Idle {
        Vec::new()
    } else {
        steps
            .iter()
            .filter_map(|step| {
                let state = step.state.filter(|state| state.is_logged())?;
                Some(RunCardLogItem {
                    id: step.id.clone(),
                    title: step.title.clone(),
                    icon: step.icon,
                    duration: step.duration,
                    state,
                })
            })
            .collect()
    };
    let cur = current
        .and_then(|id| steps.iter().find(|step| step.id == id))
        .or_else(|| {
            steps
                .iter()
                .find(|step| step.state == Some(RunCardStepState::Running))
        });
    let ask = non_empty(ask);
    let asking = status == RunCardStatus::Asking
        || (ask.is_some() && matches!(status, RunCardStatus::Running | RunCardStatus::Paused));
    let question = ask
        .or_else(|| non_empty(cur.and_then(|step| step.ask.as_deref())))
        .unwrap_or("")
        .to_string();
    let (head_kind, head_text, head_key, buttons) = match status {
        RunCardStatus::Idle => (
            RunCardHeadKind::Idle,
            labels.idle.clone(),
            "idle".to_string(),
            RunCardButtonSet::None,
        ),
        RunCardStatus::Finished => {
            let text = if result.is_empty() {
                labels.finished.clone()
            } else {
                format!("{} · {result}", labels.finished)
            };
            let key = format!("done:{text}");
            (RunCardHeadKind::Done, text, key, RunCardButtonSet::Done)
        }
        RunCardStatus::Stopped => {
            let done = log
                .iter()
                .filter(|item| item.state == RunCardStepState::Done)
                .count();
            let text = format!("{} · {done} of {} steps", labels.stopped, steps.len());
            let key = format!("stopped:{text}");
            (RunCardHeadKind::Stopped, text, key, RunCardButtonSet::Done)
        }
        _ if asking && !question.is_empty() => (
            RunCardHeadKind::Ask,
            question.clone(),
            format!("ask:{question}"),
            RunCardButtonSet::Ask,
        ),
        _ => {
            let paused = status == RunCardStatus::Paused;
            (
                if paused {
                    RunCardHeadKind::Paused
                } else {
                    RunCardHeadKind::Run
                },
                cur.map(|step| step.title.clone()).unwrap_or_default(),
                format!("step:{}", cur.map(|step| step.id.as_str()).unwrap_or("")),
                if paused {
                    RunCardButtonSet::Paused
                } else {
                    RunCardButtonSet::Run
                },
            )
        }
    };
    RunCardView {
        status,
        head_key,
        head_kind,
        head_text,
        head_step: cur.map(|step| step.id.clone()),
        log,
        buttons: if show_controls {
            buttons
        } else {
            RunCardButtonSet::None
        },
        timer,
        question,
    }
}

/// Header timer: `m:ss`, floored, never negative.
pub fn format_run_card_time(seconds: f64) -> String {
    let whole = (seconds + 1e-6).floor().max(0.0) as u64;
    format!("{}:{:02}", whole / 60, whole % 60)
}

/// Duration column text of a logged step.
pub fn format_run_card_duration(
    duration: Option<f64>,
    state: RunCardStepState,
    skipped: &str,
) -> String {
    if state == RunCardStepState::Skipped {
        return skipped.to_string();
    }
    let Some(duration) = duration else {
        return String::new();
    };
    if duration < 60.0 {
        format!("{}s", to_fixed_one(duration))
    } else {
        format!(
            "{}m {}s",
            (duration / 60.0).floor(),
            (duration % 60.0).round()
        )
    }
}

fn to_fixed_one(value: f64) -> String {
    if value < 0.0 {
        format!(
            "-{}",
            modus_ui_contracts::javascript_to_fixed_one_decimal(-value)
        )
    } else {
        modus_ui_contracts::javascript_to_fixed_one_decimal(value)
    }
}

/// Polite live-region text announced for the header.
pub fn run_card_live_text(view: &RunCardView, labels: &RunCardLabels) -> String {
    match view.head_kind {
        RunCardHeadKind::Idle => labels.idle.clone(),
        RunCardHeadKind::Ask => format!("Needs your permission: {}", view.head_text),
        RunCardHeadKind::Done | RunCardHeadKind::Stopped => view.head_text.clone(),
        RunCardHeadKind::Paused => format!("Paused: {}", view.head_text),
        RunCardHeadKind::Run => format!("Running: {}", view.head_text),
    }
}

/// Accessible name of one log row.
pub fn run_card_row_label(item: &RunCardLogItem) -> String {
    let state = match item.state {
        RunCardStepState::Skipped => "skipped",
        RunCardStepState::Failed => "failed",
        _ => "done",
    };
    let duration = match item.duration {
        Some(duration) if item.state != RunCardStepState::Skipped => {
            format!(" in {} seconds", to_fixed_one(duration))
        }
        _ => String::new(),
    };
    format!("{}, {state}{duration}", item.title)
}

/* geometry, in card units (1 unit = 1 px at scale 1; the card is 260 wide) */
const CARD_W: f64 = 260.0;
const HEAD_H: f64 = 31.0;
const PAD_IDLE: f64 = 4.5;
const PAD: f64 = 6.5;
const ROW_H: f64 = 25.8;
const ROWS_TOP_GAP: f64 = 7.1;
const ROWS_BOTTOM_GAP: f64 = 11.8;
const HEAD_BTN_GAP: f64 = 6.3;
const BTN_H: f64 = 31.3;
const BTN_GAP: f64 = 6.0;
const BOTTOM: f64 = 6.0;
const ICON_X: f64 = 21.6;
const TEXT_X: f64 = 34.7;
const RIGHT_X: f64 = 21.0;
const BTN_ICON_L: f64 = 11.0;
const BTN_TEXT_L: f64 = 28.7;
const BTN_PAD_R: f64 = 15.0;
const TXT: &str = "0.865em";
/// Spinner angle React draws while motion is settled (reduced motion).
const STILL_SPINNER_DEG: u32 = 40;

fn num(value: f64) -> String {
    format!("{value}")
}

fn u(value: f64) -> String {
    format!("{}em", value / 13.0)
}

/// Card height in units for a number of log rows and the button row.
pub fn run_card_height(rows: usize, buttons: bool) -> f64 {
    if !buttons && rows == 0 {
        return PAD_IDLE * 2.0 + HEAD_H;
    }
    let body = if rows > 0 {
        ROWS_TOP_GAP + rows as f64 * ROW_H + if buttons { ROWS_BOTTOM_GAP } else { BOTTOM }
    } else if buttons {
        HEAD_BTN_GAP
    } else {
        PAD
    };
    PAD + HEAD_H + body + if buttons { BTN_H + BOTTOM } else { 0.0 }
}

fn row_top(slot: usize) -> f64 {
    PAD + HEAD_H + ROWS_TOP_GAP + slot as f64 * ROW_H
}

/// Pre-measurement button width fallback (`label.length` is UTF-16 units).
fn button_width(label: &str) -> f64 {
    BTN_TEXT_L + label.encode_utf16().count() as f64 * 6.2 + BTN_PAD_R
}

fn icon_path(name: &str) -> Option<&'static str> {
    Some(match name {
        "package" => {
            "M12 2.9 19.8 7.3v9.4L12 21.1 4.2 16.7V7.3Z M4.5 7.5 12 11.9l7.5-4.4 M12 11.9v9"
        }
        "file" => {
            "M6.6 3h7.3l4 4v13.2a.8.8 0 0 1-.8.8H6.6a.8.8 0 0 1-.8-.8V3.8a.8.8 0 0 1 .8-.8Z M13.6 3.2v4.2h4.1 M9 12.6h6 M9 16.2h6"
        }
        "lock" => {
            "M6.6 10.6h10.8a1 1 0 0 1 1 1v7.9a1 1 0 0 1-1 1H6.6a1 1 0 0 1-1-1v-7.9a1 1 0 0 1 1-1Z M8.6 10.6V8a3.4 3.4 0 0 1 6.8 0v2.6"
        }
        "flask" => {
            "M9.4 3.2h5.2 M10.4 3.2v6L5.3 18.2A1.8 1.8 0 0 0 6.9 21h10.2a1.8 1.8 0 0 0 1.6-2.8L13.6 9.2v-6 M7.4 15.2h9.2"
        }
        "globe" => {
            "M3.2 12a8.8 8.8 0 1 0 17.6 0a8.8 8.8 0 1 0-17.6 0 M3.6 12h16.8 M12 3.3c2.3 2.4 3.4 5.3 3.4 8.7s-1.1 6.3-3.4 8.7c-2.3-2.4-3.4-5.3-3.4-8.7S9.7 5.7 12 3.3Z"
        }
        "search" => "M4.2 10.6a6.4 6.4 0 1 0 12.8 0a6.4 6.4 0 1 0-12.8 0 M15.4 15.4l5 5",
        "pencil" => "M15.6 4.4l4 4L8.6 19.4 4 20l.6-4.6Z M13.4 6.6l4 4",
        "terminal" => {
            "M4.6 4.6h14.8a1 1 0 0 1 1 1v12.8a1 1 0 0 1-1 1H4.6a1 1 0 0 1-1-1V5.6a1 1 0 0 1 1-1Z M7.6 9.4l2.8 2.6-2.8 2.6 M12.6 14.8h3.8"
        }
        "folder" => {
            "M3.6 6.6a1 1 0 0 1 1-1h4.9l2 2.1h7.9a1 1 0 0 1 1 1v9.7a1 1 0 0 1-1 1H4.6a1 1 0 0 1-1-1Z"
        }
        "cloud" => "M7.2 18.6h9.9a3.9 3.9 0 0 0 .5-7.8A5.4 5.4 0 0 0 7.2 9.6a4.5 4.5 0 0 0 0 9Z",
        "chat" => {
            "M4.6 5h14.8a1 1 0 0 1 1 1v9.4a1 1 0 0 1-1 1h-9.2L5.8 19.8v-3.4H4.6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z"
        }
        "spark" => {
            "M12 3.6c.6 4.5 2.9 6.8 7.4 7.4-4.5.6-6.8 2.9-7.4 7.4-.6-4.5-2.9-6.8-7.4-7.4 4.5-.6 6.8-2.9 7.4-7.4Z"
        }
        "clock" => "M3.8 12a8.2 8.2 0 1 0 16.4 0a8.2 8.2 0 1 0-16.4 0 M12 7.6V12l2.9 1.9",
        "question" => {
            "M3.6 12a8.4 8.4 0 1 0 16.8 0a8.4 8.4 0 1 0-16.8 0 M9.7 9.6a2.4 2.4 0 0 1 4.6 1c0 1.6-2.3 1.9-2.3 3.4 M12 17.1v.2"
        }
        "check" => "M5 12.6l4.4 4.4L19 7.4",
        "x" => "M7 7l10 10 M17 7L7 17",
        "arrow" => "M7.4 16.6l9.2-9.2 M9.4 7.4h7.2v7.2",
        "refresh" => "M19.4 12a7.4 7.4 0 1 1-2.2-5.3 M19.6 4.4v4.5h-4.5",
        "stop" => {
            "M7.6 6.6h8.8a1 1 0 0 1 1 1v8.8a1 1 0 0 1-1 1H7.6a1 1 0 0 1-1-1V7.6a1 1 0 0 1 1-1Z"
        }
        "pause" => "M9 6.4v11.2 M15 6.4v11.2",
        "play" => "M8.4 5.8 18.2 12l-9.8 6.2Z",
        _ => return None,
    })
}

fn glyph(name: &str, size: f64, color: &str, weight: f64, fill: bool) -> Element {
    let Some(d) = icon_path(name) else {
        return rsx! {};
    };
    let size = u(size);
    rsx! {
        svg {
            "aria-hidden": "true",
            "data-glyph": name.to_string(),
            "focusable": "false",
            height: size.clone(),
            style: "display:block;overflow:visible",
            view_box: "0 0 24 24",
            width: size,
            path {
                d,
                fill: if fill { color.to_string() } else { "none".to_string() },
                stroke: color.to_string(),
                stroke_linecap: "round",
                stroke_linejoin: "round",
                stroke_width: num(weight),
            }
        }
    }
}

fn head_icon(kind: RunCardHeadKind, colors: &RunCardColors, reduced_motion: bool) -> Element {
    match kind {
        RunCardHeadKind::Run => {
            let angle = if reduced_motion { STILL_SPINNER_DEG } else { 0 };
            let size = u(11.5);
            rsx! {
                svg {
                    "aria-hidden": "true",
                    "data-glyph": "spinner",
                    "data-spinner": if reduced_motion { "static" } else { "animated" },
                    height: size.clone(),
                    style: "display:block;transform:rotate({angle}deg)",
                    view_box: "0 0 24 24",
                    width: size,
                    circle {
                        cx: "12",
                        cy: "12",
                        r: "8.6",
                        fill: "none",
                        stroke: colors.icon_color.clone(),
                        stroke_opacity: "0.35",
                        stroke_width: "2.4",
                    }
                    path {
                        d: "M12 3.4a8.6 8.6 0 0 1 8.6 8.6",
                        fill: "none",
                        stroke: colors.color.clone(),
                        stroke_linecap: "round",
                        stroke_width: "2.4",
                    }
                }
            }
        }
        RunCardHeadKind::Paused => glyph("pause", 11.0, &colors.color, 2.8, false),
        RunCardHeadKind::Ask => glyph("question", 12.0, &colors.ask_color, 2.1, false),
        RunCardHeadKind::Done => glyph("check", 11.5, &colors.success_text, 2.5, false),
        RunCardHeadKind::Stopped => glyph("stop", 11.0, &colors.icon_color, 2.2, false),
        RunCardHeadKind::Idle => glyph("clock", 11.5, &colors.icon_color, 2.1, false),
    }
}

fn button_glyph(icon: &str, color: &str) -> Element {
    let size = match icon {
        "pause" | "stop" | "play" => 9.5,
        "refresh" => 11.5,
        _ => 10.5,
    };
    let weight = match icon {
        "pause" => 3.0,
        "play" => 1.6,
        _ => 2.4,
    };
    glyph(icon, size, color, weight, icon == "play")
}

fn sanitize_instance_id(value: &str) -> String {
    let id: String = value.chars().filter(char::is_ascii_alphanumeric).collect();
    if id.is_empty() {
        "runcard".to_string()
    } else {
        id
    }
}

/// Step/question payload passed to the Allow and Not now callbacks.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunCardPermission {
    pub step_id: Option<String>,
    pub question: String,
}

/// Controlled run card: settled SSR frame of `RunCard` with its semantics.
///
/// `reduced_motion: true` renders `data-motion="static"` and the still spinner
/// angle; otherwise the same settled frame is marked `data-motion="animated"`
/// for the host animation runtime.
#[component]
pub fn RunCard(
    status: RunCardStatus,
    steps: Vec<RunCardStep>,
    current: Option<String>,
    ask: Option<String>,
    elapsed: Option<f64>,
    controls: Option<bool>,
    result: Option<String>,
    max_rows: Option<usize>,
    labels: Option<RunCardLabels>,
    size: Option<RunCardSize>,
    title: Option<String>,
    colors: Option<RunCardColors>,
    font: Option<String>,
    class: Option<String>,
    style: Option<String>,
    reduced_motion: Option<bool>,
    instance_id: Option<String>,
    on_start: Option<EventHandler<()>>,
    on_pause: Option<EventHandler<Option<String>>>,
    on_resume: Option<EventHandler<Option<String>>>,
    on_stop: Option<EventHandler<Option<String>>>,
    on_allow: Option<EventHandler<RunCardPermission>>,
    on_deny: Option<EventHandler<RunCardPermission>>,
    on_review: Option<EventHandler<()>>,
    on_rerun: Option<EventHandler<()>>,
) -> Element {
    let labels = labels.unwrap_or_default();
    let colors = colors.unwrap_or_default();
    let controls = controls.unwrap_or(true);
    let max_rows = max_rows.unwrap_or(4);
    let size = size.unwrap_or_default();
    let reduced_motion = reduced_motion.unwrap_or(false);
    let font = font.unwrap_or_else(|| {
        r#"-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", system-ui, sans-serif"#
            .to_string()
    });
    let title = title.unwrap_or_else(|| "Agent run".to_string());
    let result = result.unwrap_or_else(|| "build ready".to_string());
    let cls = format!(
        "lsrc{}",
        sanitize_instance_id(instance_id.as_deref().unwrap_or(""))
    );

    let view = build_run_card_view(
        &steps,
        status,
        current.as_deref(),
        ask.as_deref(),
        elapsed.unwrap_or(0.0),
        &labels,
        &result,
        controls,
    );
    let live_text = run_card_live_text(&view, &labels);
    let can_start = view.status == RunCardStatus::Idle && on_start.is_some();

    let rows: Vec<RunCardLogItem> = view
        .log
        .iter()
        .skip(view.log.len().saturating_sub(max_rows))
        .cloned()
        .collect();
    let buttons_live = view.buttons != RunCardButtonSet::None;
    let height = run_card_height(rows.len(), buttons_live);
    let inset = if buttons_live || !rows.is_empty() {
        PAD
    } else {
        PAD_IDLE
    };
    let head_w = CARD_W - inset * 2.0;
    let max_h = run_card_height(max_rows, controls);
    let (fit, scale) = match size {
        RunCardSize::Fit => (true, 1.0),
        RunCardSize::Scale(scale) => (false, scale),
    };
    let font_px = 13.0 * scale;

    let mut root_style = vec![
        "position:relative".to_string(),
        "width:100%".to_string(),
        if fit {
            "height:100%".to_string()
        } else {
            format!("height:{}px", num(max_h * scale))
        },
    ];
    if fit {
        root_style.push("min-height:360px".to_string());
    }
    root_style.push(format!("font-family:{font}"));
    if let Some(extra) = style.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        root_style.push(extra.trim_end_matches(';').to_string());
    }
    let root_style = root_style.join(";");

    let focus_ring = format!(
        "outline: {} solid {}; outline-offset: {};",
        u(2.0),
        colors.color,
        u(2.0)
    );
    let css = format!(
        ".{cls}-btn:focus-visible {{ {focus_ring} }}\n\
         .{cls}-btn:active {{ transform: scale(0.96); }}\n\
         .{cls}-btn {{ transition: transform 0.18s cubic-bezier(.3,1.4,.6,1); }}\n\
         .{cls}-head:focus-visible {{ {focus_ring} }}\n\
         .{cls}-sr {{ position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; padding: 0; }}"
    );
    let measure_labels = [
        labels.pause.clone(),
        labels.resume.clone(),
        labels.stop.clone(),
        labels.allow.clone(),
        labels.deny.clone(),
        labels.review.clone(),
        labels.rerun.clone(),
    ];

    let card_style = format!(
        "position:relative;width:{};height:{};border-radius:{};background:{};box-shadow:0 0 0 {} {}, 0 {} {} rgba(40, 32, 20, 0.09), 0 {} {} rgba(40, 32, 20, 0.05);overflow:hidden;-webkit-font-smoothing:antialiased",
        u(CARD_W),
        u(height),
        u(19.5),
        colors.background,
        u(0.8),
        colors.border,
        u(4.0),
        u(14.0),
        u(1.0),
        u(3.0),
    );

    let head_fill = match view.head_kind {
        RunCardHeadKind::Idle | RunCardHeadKind::Stopped => colors.idle_surface.clone(),
        RunCardHeadKind::Ask => colors.ask_surface.clone(),
        RunCardHeadKind::Done => colors.success.clone(),
        RunCardHeadKind::Run | RunCardHeadKind::Paused => colors.surface.clone(),
    };
    let text_color = match view.head_kind {
        RunCardHeadKind::Done => colors.success_text.clone(),
        RunCardHeadKind::Idle => colors.muted.clone(),
        _ => colors.color.clone(),
    };
    let done = view.head_kind == RunCardHeadKind::Done;
    let timer_color = if done {
        colors.success_text.clone()
    } else {
        colors.muted.clone()
    };
    let head_style = format!(
        "position:absolute;left:{};top:{};width:{};height:{};border-radius:{};background:{head_fill};overflow:hidden;cursor:{}",
        u(inset),
        u(inset),
        u(head_w),
        u(HEAD_H),
        u(HEAD_H / 2.0),
        if can_start { "pointer" } else { "default" },
    );
    let head_icon_style = format!(
        "position:absolute;left:{};top:50%;width:{};height:{};margin-top:{};display:flex;align-items:center;justify-content:center",
        u(ICON_X - inset - 6.0),
        u(12.0),
        u(12.0),
        u(-6.0),
    );
    let title_style = format!(
        "position:absolute;left:{};right:{};top:0;height:100%;display:flex;align-items:center;white-space:nowrap;overflow:hidden;font-weight:{};color:{text_color}",
        u(TEXT_X - inset),
        u(RIGHT_X - inset + 34.0),
        if view.head_kind == RunCardHeadKind::Idle {
            500
        } else {
            600
        },
    );
    let timer_style = format!(
        "position:absolute;right:{};top:0;height:100%;display:flex;align-items:center;color:{timer_color};opacity:{};font-variant-numeric:tabular-nums;white-space:pre",
        u(RIGHT_X - inset),
        if done { "0.86" } else { "1" },
    );
    let timer_text = format_run_card_time(view.timer);

    let defs = run_card_button_defs(view.buttons, &labels);
    let (w1, w2) = if buttons_live {
        (button_width(&defs[0].label), button_width(&defs[1].label))
    } else {
        (80.0, 70.0)
    };
    let button_row_style = format!(
        "position:absolute;left:0;top:{};width:100%;height:{};opacity:{};pointer-events:{};visibility:{}",
        u(height - BOTTOM - BTN_H),
        u(BTN_H),
        if buttons_live { "1" } else { "0" },
        if buttons_live { "auto" } else { "none" },
        if buttons_live { "visible" } else { "hidden" },
    );

    let step_id = view.head_step.clone();
    let question = view.question.clone();
    let start = move || {
        if let Some(handler) = on_start {
            handler.call(());
        }
    };
    let press = move |action: RunCardAction| {
        if !buttons_live {
            return;
        }
        let permission = || RunCardPermission {
            step_id: step_id.clone(),
            question: question.clone(),
        };
        match action {
            RunCardAction::Pause => {
                if let Some(h) = on_pause {
                    h.call(step_id.clone());
                }
            }
            RunCardAction::Resume => {
                if let Some(h) = on_resume {
                    h.call(step_id.clone());
                }
            }
            RunCardAction::Stop => {
                if let Some(h) = on_stop {
                    h.call(step_id.clone());
                }
            }
            RunCardAction::Allow => {
                if let Some(h) = on_allow {
                    h.call(permission());
                }
            }
            RunCardAction::Deny => {
                if let Some(h) = on_deny {
                    h.call(permission());
                }
            }
            RunCardAction::Review => {
                if let Some(h) = on_review {
                    h.call(());
                }
            }
            RunCardAction::Rerun => {
                if let Some(h) = on_rerun {
                    h.call(());
                }
            }
        }
    };

    let buttons = defs.into_iter().zip([(PAD, w1), (PAD + w1 + BTN_GAP, w2)]).map(|(def, (left, width))| {
        let (fill, ink) = match def.variant {
            RunCardButtonVariant::Primary => (colors.accent.clone(), colors.accent_text.clone()),
            RunCardButtonVariant::Danger => (colors.danger_surface.clone(), colors.danger.clone()),
            RunCardButtonVariant::Secondary => (colors.secondary.clone(), colors.color.clone()),
        };
        let button_style = format!(
            "position:absolute;left:{};top:0;width:{};height:{};padding:0;margin:0;border:none;border-radius:{};background:{fill};color:{ink};font:inherit;font-weight:600;font-size:1em;cursor:{};overflow:hidden;-webkit-tap-highlight-color:transparent",
            u(left),
            u(width),
            u(BTN_H),
            u(BTN_H / 2.0),
            if buttons_live { "pointer" } else { "default" },
        );
        let icon_style = format!("position:absolute;left:{};top:50%;transform:translateY(-50%)", u(BTN_ICON_L));
        let label_style = format!("position:absolute;left:{}", u(BTN_TEXT_L));
        let action = def.action;
        let press = press.clone();
        rsx! {
            button {
                key: "{action.as_str()}",
                aria_hidden: if !buttons_live { "true" },
                aria_label: def.label.clone(),
                class: "{cls}-btn",
                "data-action": action.as_str(),
                "data-variant": def.variant.as_str(),
                style: button_style,
                tabindex: if buttons_live { "0" } else { "-1" },
                r#type: "button",
                onclick: move |_| press(action),
                span {
                    aria_hidden: "true",
                    style: "position:absolute;left:0;top:0;height:100%;display:flex;align-items:center;white-space:nowrap;opacity:1",
                    span { style: icon_style, {button_glyph(def.icon, &ink)} }
                    span { style: label_style,
                        span { style: "font-size:{TXT}", "{def.label}" }
                    }
                }
            }
        }
    });

    let row_nodes = rows.iter().enumerate().map(|(slot, item)| {
        let row_style = format!(
            "position:absolute;left:0;top:{};width:{};height:{};opacity:1",
            u(row_top(slot)),
            u(CARD_W),
            u(ROW_H),
        );
        let icon_style = format!(
            "position:absolute;left:{};top:50%;margin-top:{};opacity:1",
            u(ICON_X - 5.5),
            u(-5.5),
        );
        let title_style = format!(
            "position:absolute;left:{};right:{};top:0;height:100%;display:flex;align-items:center;white-space:nowrap;overflow:hidden;font-weight:400;color:{};opacity:{}",
            u(TEXT_X),
            u(RIGHT_X + 34.0),
            colors.color,
            if item.state == RunCardStepState::Skipped { "0.55" } else { "1" },
        );
        let duration_style = format!(
            "position:absolute;right:{};top:0;height:100%;display:flex;align-items:center;color:{};font-variant-numeric:tabular-nums;opacity:1",
            u(RIGHT_X),
            colors.muted,
        );
        let icon = if item.icon == RunCardIcon::None {
            rsx! {}
        } else {
            let name = if item.state == RunCardStepState::Failed {
                "x"
            } else {
                item.icon.as_str()
            };
            glyph(name, 11.0, &colors.icon_color, 2.0, false)
        };
        let duration = format_run_card_duration(item.duration, item.state, &labels.skipped);
        rsx! {
            li {
                key: "{item.id}",
                aria_label: run_card_row_label(item),
                "data-step-id": item.id.clone(),
                "data-step-state": item.state.as_str(),
                style: row_style,
                span { aria_hidden: "true", style: icon_style, {icon} }
                span { aria_hidden: "true", style: title_style,
                    span { style: "font-size:{TXT}", "{item.title}" }
                }
                span { aria_hidden: "true", style: duration_style,
                    span { style: "font-size:{TXT}", "{duration}" }
                }
            }
        }
    });

    let timer_digits = timer_text.chars().map(|ch| {
        rsx! {
            span { style: "display:inline-block", "{ch}" }
        }
    });

    let head_label = format!("{}. Start the run", labels.idle);
    rsx! {
        div {
            aria_label: title,
            class: class.unwrap_or_default(),
            "data-buttons": view.buttons.as_str(),
            "data-head-kind": view.head_kind.as_str(),
            "data-motion": if reduced_motion { "static" } else { "animated" },
            "data-run-card": "",
            "data-status": view.status.as_str(),
            role: "group",
            style: root_style,
            style { "{css}" }
            div {
                aria_hidden: "true",
                "data-run-card-measure": "host",
                style: "position:absolute;visibility:hidden;pointer-events:none;font-size:{num(font_px * 0.865)}px;font-weight:600;white-space:nowrap;left:0;top:0",
                for label in measure_labels {
                    span { "data-k": "l:{label}", style: "display:inline-block", "{label}" }
                }
            }
            div { style: "position:absolute;left:0px;top:0px;font-size:{num(font_px)}px;line-height:1.25;color:{colors.color}",
                div { style: card_style,
                    ol {
                        aria_label: "Finished steps",
                        style: "list-style:none;margin:0;padding:0",
                        {row_nodes}
                    }
                    div {
                        aria_label: if can_start { head_label },
                        class: "{cls}-head",
                        "data-run-card-head": view.head_kind.as_str(),
                        role: if can_start { "button" },
                        style: head_style,
                        tabindex: if can_start { "0" },
                        onclick: move |_| {
                            if can_start {
                                start();
                            }
                        },
                        onkeydown: move |event: KeyboardEvent| {
                            let key = event.key();
                            if can_start
                                && (key == Key::Enter || key == Key::Character(" ".to_string()))
                            {
                                event.prevent_default();
                                start();
                            }
                        },
                        span { aria_hidden: "true", style: head_icon_style,
                            span { style: "position:absolute;opacity:1",
                                {head_icon(view.head_kind, &colors, reduced_motion)}
                            }
                        }
                        span { aria_hidden: "true", style: title_style,
                            span { style: "white-space:pre;font-size:{TXT}", "{view.head_text}" }
                        }
                        span { aria_hidden: "true", style: timer_style,
                            span { style: "font-size:{TXT}", {timer_digits} }
                        }
                    }
                    div {
                        "data-run-card-actions": view.buttons.as_str(),
                        style: button_row_style,
                        {buttons}
                    }
                }
            }
            div {
                aria_live: "polite",
                class: "{cls}-sr",
                role: "status",
                "{live_text}"
            }
        }
    }
}

/// Activity-timeline slot: the read-only `RunCard` over the shared projection.
///
/// Mirrors `ActivityTimeline` (running status, no controls, three rows, scale
/// 1, theme tokens). React keys the card by `startedAt` and counts elapsed
/// time locally from mount, so `elapsed` stays host-supplied.
#[component]
pub fn ActivityRunCard(
    projection: RunCardActivityProjection,
    title: String,
    elapsed: Option<f64>,
    reduced_motion: Option<bool>,
) -> Element {
    rsx! {
        div { class: "px-2 pb-2", "data-testid": "activity-run-card",
            RunCard {
                key: "{projection.started_at}",
                colors: RunCardColors::activity_tokens(),
                controls: false,
                current: projection.current.clone(),
                elapsed,
                font: "var(--font-sans)".to_string(),
                max_rows: 3,
                reduced_motion,
                size: RunCardSize::Scale(1.0),
                status: RunCardStatus::Running,
                steps: projection.steps.clone(),
                title,
            }
        }
    }
}
