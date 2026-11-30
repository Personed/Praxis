//! Rust port of `features/dictation/dictationModel.ts` and
//! `features/dictation/dictationSessionModel.ts`.
//!
//! Pure dictation helpers only: the Web Speech session, microphone analyser,
//! interval timer and canvas animation stay host-bound. Numeric helpers keep
//! JavaScript semantics (`Math.max`/`Math.min` NaN propagation, V8's fdlibm
//! `Math.exp`, `Number#toString`), and whitespace follows ECMAScript `\s`/`trim`.

use crate::provider_form::{js_number_to_string, js_trim};

pub const DICTATION_UNSUPPORTED_REASON: &str = "dictation.unavailable.noRecognition";

/// Phase of the voice-input session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DictationPhase {
    Unavailable,
    Idle,
    Requesting,
    Listening,
    Finishing,
    Error,
}

impl DictationPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::Idle => "idle",
            Self::Requesting => "requesting",
            Self::Listening => "listening",
            Self::Finishing => "finishing",
            Self::Error => "error",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "unavailable" => Self::Unavailable,
            "idle" => Self::Idle,
            "requesting" => Self::Requesting,
            "listening" => Self::Listening,
            "finishing" => Self::Finishing,
            "error" => Self::Error,
            _ => return None,
        })
    }
}

/// Whether the runtime can dictate; `reason` is a shell-text catalog key.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DictationAvailability {
    Available,
    Unavailable { reason: String },
}

impl DictationAvailability {
    pub fn is_available(&self) -> bool {
        matches!(self, Self::Available)
    }

    pub fn reason(&self) -> Option<&str> {
        match self {
            Self::Available => None,
            Self::Unavailable { reason } => Some(reason),
        }
    }
}

/// Shell-text key plus the optional `{code}` variable.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DictationMessage {
    pub key: String,
    pub code: Option<String>,
}

impl DictationMessage {
    pub fn new(key: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            code: None,
        }
    }

    /// Catalog variables in the shape `shell_text` expects.
    pub fn vars(&self) -> Option<serde_json::Value> {
        self.code
            .as_ref()
            .map(|code| serde_json::json!({ "code": code }))
    }
}

/// `hostBlockedReason` is JS-truthy checked, so an empty reason is ignored.
pub fn resolve_dictation_availability(
    recognition: bool,
    host_blocked_reason: Option<&str>,
) -> DictationAvailability {
    if let Some(reason) = host_blocked_reason.filter(|reason| !reason.is_empty()) {
        return DictationAvailability::Unavailable {
            reason: reason.to_string(),
        };
    }
    if !recognition {
        return DictationAvailability::Unavailable {
            reason: DICTATION_UNSUPPORTED_REASON.to_string(),
        };
    }
    DictationAvailability::Available
}

/// ECMAScript `\s` (WhiteSpace + LineTerminator), the same set `trim` strips.
pub(crate) fn is_js_whitespace(ch: char) -> bool {
    matches!(
        ch,
        '\u{9}'..='\u{d}'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// `text.split(/\s+/).filter(Boolean)`.
pub fn split_transcript_words(text: &str) -> Vec<String> {
    text.split(is_js_whitespace)
        .filter(|word| !word.is_empty())
        .map(str::to_string)
        .collect()
}

/// Committed (final) text followed by the still-changing interim guess.
pub fn merge_transcript(final_text: &str, interim_text: &str) -> String {
    [js_trim(final_text), js_trim(interim_text)]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Text inserted at the caret: whitespace-collapsed dictation, prefixed by a
/// space unless the draft is empty or already ends in whitespace.
pub fn dictation_insertion(draft_before_caret: &str, dictated: &str) -> String {
    let text = split_transcript_words(js_trim(dictated)).join(" ");
    if text.is_empty() {
        return String::new();
    }
    match draft_before_caret.chars().next_back() {
        None => text,
        Some(last) if is_js_whitespace(last) => text,
        Some(_) => format!(" {text}"),
    }
}

/// Length of the shared word prefix; words after it are new and animate in.
pub fn shared_word_prefix<A: AsRef<str>, B: AsRef<str>>(previous: &[A], next: &[B]) -> usize {
    previous
        .iter()
        .zip(next)
        .take_while(|(left, right)| left.as_ref() == right.as_ref())
        .count()
}

/// `Math.max(a, b)`: NaN wins, `+0` beats `-0`.
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == b {
        if a.is_sign_negative() { b } else { a }
    } else if a > b {
        a
    } else {
        b
    }
}

/// `Math.min(a, b)`: NaN wins, `-0` beats `+0`.
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == b {
        if a.is_sign_negative() { a } else { b }
    } else if a < b {
        a
    } else {
        b
    }
}

/// `m:ss` recording clock; NaN and Infinity print like JavaScript (`NaN:NaN`).
pub fn format_dictation_clock(seconds: f64) -> String {
    let whole = js_max(0.0, seconds.floor());
    let minutes = (whole / 60.0).floor();
    let rest = whole % 60.0;
    let pad = if rest < 10.0 { "0" } else { "" };
    format!(
        "{}:{pad}{}",
        js_number_to_string(minutes),
        js_number_to_string(rest)
    )
}

fn high_word(value: f64) -> u32 {
    (value.to_bits() >> 32) as u32
}

fn with_high_word(value: f64, high: u32) -> f64 {
    f64::from_bits((u64::from(high) << 32) | (value.to_bits() & 0xffff_ffff))
}

/// V8's `Math.exp` (fdlibm `__ieee754_exp`), so smoothing is bit-identical to the renderer.
pub(crate) fn js_exp(x: f64) -> f64 {
    const HALF: [f64; 2] = [0.5, -0.5];
    const HUGE: f64 = 1.0e300;
    const TWOM1000: f64 = 9.332_636_185_032_189e-302;
    const O_THRESHOLD: f64 = 7.097_827_128_933_84e2;
    const U_THRESHOLD: f64 = -7.451_332_191_019_411e2;
    const LN2_HI: [f64; 2] = [6.931_471_803_691_238e-1, -6.931_471_803_691_238e-1];
    const LN2_LO: [f64; 2] = [1.908_214_929_270_587_7e-10, -1.908_214_929_270_587_7e-10];
    const INV_LN2: f64 = std::f64::consts::LOG2_E;
    const P1: f64 = 1.666_666_666_666_660_2e-1;
    const P2: f64 = -2.777_777_777_701_559_3e-3;
    const P3: f64 = 6.613_756_321_437_934e-5;
    const P4: f64 = -1.653_390_220_546_525_2e-6;
    const P5: f64 = 4.138_136_797_057_238_5e-8;

    let mut x = x;
    let mut hx = high_word(x);
    let xsb = (hx >> 31) as usize;
    hx &= 0x7fff_ffff;

    if hx >= 0x4086_2e42 {
        if hx >= 0x7ff0_0000 {
            if x.is_nan() {
                return x + x;
            }
            return if xsb == 0 { x } else { 0.0 };
        }
        if x > O_THRESHOLD {
            return HUGE * HUGE;
        }
        if x < U_THRESHOLD {
            return TWOM1000 * TWOM1000;
        }
    }

    let mut hi = 0.0;
    let mut lo = 0.0;
    let k: i32;
    if hx > 0x3fd6_2e42 {
        if hx < 0x3ff0_a2b2 {
            hi = x - LN2_HI[xsb];
            lo = LN2_LO[xsb];
            k = 1 - 2 * xsb as i32;
        } else {
            k = (INV_LN2 * x + HALF[xsb]) as i32;
            let t = f64::from(k);
            hi = x - t * LN2_HI[0];
            lo = t * LN2_LO[0];
        }
        x = hi - lo;
    } else if hx < 0x3e30_0000 {
        if HUGE + x > 1.0 {
            return 1.0 + x;
        }
        k = 0;
    } else {
        k = 0;
    }

    let t = x * x;
    let c = x - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
    if k == 0 {
        return 1.0 - ((x * c) / (c - 2.0) - x);
    }
    let y = 1.0 - ((lo - (x * c) / (2.0 - c)) - hi);
    if k >= -1021 {
        with_high_word(y, high_word(y).wrapping_add((k << 20) as u32))
    } else {
        with_high_word(y, high_word(y).wrapping_add(((k + 1000) << 20) as u32)) * TWOM1000
    }
}

/// Fast attack, slow release, so the mound heaves with speech and settles in pauses.
/// Non-finite targets count as silence; a NaN `dt_seconds` or `previous` yields NaN.
pub fn smooth_level(previous: f64, target: f64, dt_seconds: f64) -> f64 {
    let clamped = js_min(
        1.0,
        js_max(0.0, if target.is_finite() { target } else { 0.0 }),
    );
    let rate = if clamped > previous { 18.0 } else { 3.2 };
    let t = 1.0 - js_exp(-rate * js_max(0.0, dt_seconds));
    previous + (clamped - previous) * t
}

/// RMS of time-domain samples (0-255, centred on 128) mapped to a perceptual 0..1 level.
/// `None` is a missing array-like element (`samples[i] ?? 128`).
pub fn level_from_time_domain(samples: &[Option<f64>]) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let mut sum = 0.0;
    for sample in samples {
        let value = (sample.unwrap_or(128.0) - 128.0) / 128.0;
        sum += value * value;
    }
    let rms = (sum / samples.len() as f64).sqrt();
    js_min(1.0, js_max(0.0, (rms - 0.01) * 6.0))
}

/// [`level_from_time_domain`] for an analyser `Uint8Array` buffer.
pub fn level_from_byte_time_domain(samples: &[u8]) -> f64 {
    let samples: Vec<Option<f64>> = samples
        .iter()
        .map(|sample| Some(f64::from(*sample)))
        .collect();
    level_from_time_domain(&samples)
}

/// Known Web Speech error codes map to a dedicated message; anything else is
/// `dictation.error.stopped` with the raw `{code}`.
pub fn dictation_error_message(code: &str) -> DictationMessage {
    let key = match code {
        "not-allowed" => "dictation.error.notAllowed",
        "service-not-allowed" => "dictation.error.serviceNotAllowed",
        "audio-capture" => "dictation.error.audioCapture",
        "network" => "dictation.error.network",
        "language-not-supported" => "dictation.error.language",
        _ => {
            return DictationMessage {
                key: "dictation.error.stopped".to_string(),
                code: Some(code.to_string()),
            };
        }
    };
    DictationMessage::new(key)
}

/// Recognition codes that only mean "nothing was heard"; they end the session quietly.
pub fn is_benign_dictation_error(code: &str) -> bool {
    code == "no-speech" || code == "aborted"
}

pub fn dictation_status_label(phase: DictationPhase) -> Option<&'static str> {
    match phase {
        DictationPhase::Requesting => Some("dictation.status.requesting"),
        DictationPhase::Listening => Some("dictation.status.listening"),
        DictationPhase::Finishing => Some("dictation.status.finishing"),
        DictationPhase::Error => Some("dictation.status.error"),
        DictationPhase::Unavailable => Some("dictation.status.unavailable"),
        DictationPhase::Idle => None,
    }
}

/// Inputs of the session phase machine (`DictationEvent` in TypeScript).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DictationEvent {
    Start,
    StartFailed,
    Stop,
    Cancel { available: bool },
    End { has_error: bool },
    Availability { available: bool },
}

pub fn initial_dictation_phase(available: bool) -> DictationPhase {
    if available {
        DictationPhase::Idle
    } else {
        DictationPhase::Unavailable
    }
}

/// A session is open (or opening) and the toolbar pill shows the recording clock.
pub fn is_dictation_live(phase: DictationPhase) -> bool {
    matches!(
        phase,
        DictationPhase::Listening | DictationPhase::Finishing | DictationPhase::Requesting
    )
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DictationToggleAction {
    Start,
    Stop,
}

impl DictationToggleAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Stop => "stop",
        }
    }
}

pub fn dictation_toggle_action(phase: DictationPhase) -> DictationToggleAction {
    if is_dictation_live(phase) {
        DictationToggleAction::Stop
    } else {
        DictationToggleAction::Start
    }
}

pub fn next_dictation_phase(current: DictationPhase, event: DictationEvent) -> DictationPhase {
    match event {
        DictationEvent::Start => DictationPhase::Listening,
        DictationEvent::StartFailed => DictationPhase::Error,
        DictationEvent::Stop => DictationPhase::Finishing,
        DictationEvent::Cancel { available } => initial_dictation_phase(available),
        DictationEvent::End { has_error } => {
            if has_error && current != DictationPhase::Finishing {
                DictationPhase::Error
            } else {
                DictationPhase::Idle
            }
        }
        DictationEvent::Availability { available } => {
            if !available {
                DictationPhase::Unavailable
            } else if current == DictationPhase::Unavailable {
                DictationPhase::Idle
            } else {
                current
            }
        }
    }
}

/// Text handed to `onCommit` when recognition ends; never on cancel or for blank transcripts.
pub fn dictation_commit_text(transcript: &str, cancelled: bool) -> Option<String> {
    let text = js_trim(transcript);
    (!cancelled && !text.is_empty()).then(|| text.to_string())
}

/// Stop-and-insert control of the dune bar.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DictationStopControl {
    Hidden,
    Enabled,
    Disabled,
}

impl DictationStopControl {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Hidden => "hidden",
            Self::Enabled => "enabled",
            Self::Disabled => "disabled",
        }
    }
}

pub fn dictation_stop_control(phase: DictationPhase) -> DictationStopControl {
    match phase {
        DictationPhase::Listening => DictationStopControl::Enabled,
        DictationPhase::Finishing => DictationStopControl::Disabled,
        _ => DictationStopControl::Hidden,
    }
}
