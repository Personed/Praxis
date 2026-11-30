//! Pure parts of `runAgentCommand` / `readTerminal` in `terminal-service.ts`:
//! yield clamping, readiness probes and signals, and the `RunCommandResult`
//! shape. Waiting, spawning and probing ports/URLs stay with the caller.

use crate::contracts::{TerminalInfo, TerminalStatus};
use crate::output::tail_text;
use serde::{Deserialize, Serialize};

pub const DEFAULT_COMMAND_YIELD_MS: i64 = 10_000;
pub const MIN_COMMAND_YIELD_MS: i64 = 250;
pub const MAX_COMMAND_YIELD_MS: i64 = 30_000;
pub const DEFAULT_BACKGROUND_YIELD_MS: i64 = 2_500;
pub const MIN_BACKGROUND_YIELD_MS: i64 = 500;
pub const MAX_BACKGROUND_YIELD_MS: i64 = 30_000;
pub const BACKGROUND_POLL_MS: i64 = 150;
pub const DEFAULT_READ_YIELD_MS: i64 = 5_000;
pub const MAX_READ_YIELD_MS: i64 = 30_000;
pub const PERSIST_THROTTLE_MS: i64 = 600;
pub const DEFAULT_RUN_OUTPUT_BYTES: usize = 12 * 1024;
pub const DEFAULT_AGENT_COLS: u32 = 120;
pub const DEFAULT_AGENT_ROWS: u32 = 30;
pub const READY_PORT_HOST: &str = "127.0.0.1";
pub const READY_PORT_TIMEOUT_MS: i64 = 500;
pub const READY_HTTP_TIMEOUT_MS: i64 = 1_500;

fn clamp(value: Option<i64>, default: i64, min: i64, max: i64) -> i64 {
    value.unwrap_or(default).max(min).min(max)
}

pub fn command_yield_ms(requested: Option<i64>) -> i64 {
    clamp(
        requested,
        DEFAULT_COMMAND_YIELD_MS,
        MIN_COMMAND_YIELD_MS,
        MAX_COMMAND_YIELD_MS,
    )
}

pub fn background_yield_ms(requested: Option<i64>) -> i64 {
    clamp(
        requested,
        DEFAULT_BACKGROUND_YIELD_MS,
        MIN_BACKGROUND_YIELD_MS,
        MAX_BACKGROUND_YIELD_MS,
    )
}

pub fn read_yield_ms(requested: Option<i64>) -> i64 {
    clamp(requested, DEFAULT_READ_YIELD_MS, 0, MAX_READ_YIELD_MS)
}

/// `ReadyWhen`: a background launch is ready when one of these holds.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadyWhen {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadyProbe<'a> {
    Log(&'a str),
    Port(u32),
    Http(&'a str),
}

impl ReadyWhen {
    /// Probes in `evaluateReady` order; empty `log`/`httpUrl` are skipped (JS falsy).
    pub fn probes(&self) -> Vec<ReadyProbe<'_>> {
        let mut probes = Vec::new();
        if let Some(log) = self.log.as_deref().filter(|log| !log.is_empty()) {
            probes.push(ReadyProbe::Log(log));
        }
        if let Some(port) = self.port {
            probes.push(ReadyProbe::Port(port));
        }
        if let Some(url) = self.http_url.as_deref().filter(|url| !url.is_empty()) {
            probes.push(ReadyProbe::Http(url));
        }
        probes
    }
}

impl ReadyProbe<'_> {
    pub fn signal(&self) -> String {
        match self {
            Self::Log(pattern) => format!("log matched /{pattern}/"),
            Self::Port(port) => format!("port {port} is accepting connections"),
            Self::Http(url) => format!("{url} returned a successful response"),
        }
    }
}

/// `matchesReadyLog`: case-insensitive ECMAScript regex; invalid never matches.
pub fn matches_ready_log(output: &str, pattern: &str) -> bool {
    if pattern.is_empty() {
        return false;
    }
    regress::Regex::with_flags(pattern, "i")
        .map(|regex| regex.find(output).is_some())
        .unwrap_or(false)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackgroundOutcome {
    Exited,
    Ready(String),
    Alive,
    AliveNotReady,
}

/// Optional `RunCommandResult` fields layered over the base result.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RunExtras {
    pub timed_out: bool,
    pub port_in_use: Option<u32>,
    pub alive: Option<bool>,
    pub ready: Option<bool>,
    pub ready_signal: Option<String>,
    pub reused: Option<bool>,
}

impl RunExtras {
    pub fn foreground(timed_out: bool) -> Self {
        Self {
            timed_out,
            ..Self::default()
        }
    }

    pub fn reused() -> Self {
        Self {
            alive: Some(true),
            reused: Some(true),
            ..Self::default()
        }
    }

    pub fn background(outcome: BackgroundOutcome, port_in_use: Option<u32>) -> Self {
        let base = Self {
            port_in_use,
            ..Self::default()
        };
        match outcome {
            BackgroundOutcome::Exited => base,
            BackgroundOutcome::Ready(signal) => Self {
                alive: Some(true),
                ready: Some(true),
                ready_signal: Some(signal),
                ..base
            },
            BackgroundOutcome::AliveNotReady => Self {
                alive: Some(true),
                ready: Some(false),
                ..base
            },
            BackgroundOutcome::Alive => Self {
                alive: Some(true),
                ..base
            },
        }
    }
}

/// `RunCommandResult`; field order matches the TypeScript spread order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunCommandResult {
    pub terminal_id: String,
    pub status: TerminalStatus,
    pub background: bool,
    pub timed_out: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
    pub output: String,
    pub truncated: bool,
    pub cursor: u64,
    pub duration_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port_in_use: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alive: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ready: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ready_signal: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reused: Option<bool>,
}

/// Inputs `resultFor` reads from a live record.
#[derive(Debug, Clone, Copy)]
pub struct RunSnapshot<'a> {
    pub info: &'a TerminalInfo,
    /// `grid.render()` after `grid.flush()`.
    pub rendered: &'a str,
    pub produced: u64,
    pub background: bool,
    pub output_bytes: Option<usize>,
    pub duration_ms: u64,
}

pub fn run_result(snapshot: RunSnapshot<'_>, extras: RunExtras) -> RunCommandResult {
    let tail = tail_text(
        snapshot.rendered,
        snapshot.output_bytes.unwrap_or(DEFAULT_RUN_OUTPUT_BYTES),
    );
    RunCommandResult {
        terminal_id: snapshot.info.id.clone(),
        status: snapshot.info.status,
        background: snapshot.background,
        timed_out: extras.timed_out,
        exit_code: snapshot.info.exit_code,
        output: tail.text,
        truncated: tail.truncated,
        cursor: snapshot.produced,
        duration_ms: snapshot.duration_ms,
        pid: snapshot.info.pid,
        port_in_use: extras.port_in_use,
        alive: extras.alive,
        ready: extras.ready,
        ready_signal: extras.ready_signal,
        reused: extras.reused,
    }
}

/// `formatElapsed` from `shared/managed-process.ts`, e.g. `45s`, `2m 27s`, `1h 5m`.
pub fn format_elapsed(ms: f64) -> String {
    let ms = if ms.is_finite() { ms } else { 0.0 };
    let total = (ms / 1000.0).floor().max(0.0) as u64;
    let (hours, minutes, seconds) = (total / 3600, (total % 3600) / 60, total % 60);
    if hours > 0 {
        format!("{hours}h {minutes}m")
    } else if minutes > 0 {
        format!("{minutes}m {seconds}s")
    } else {
        format!("{seconds}s")
    }
}

#[cfg(test)]
mod tests;
