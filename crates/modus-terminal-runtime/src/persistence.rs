//! Persistence timing policy for terminal scrollback snapshots.
//!
//! TypeScript coalesces output bursts into one SQLite upsert per terminal per
//! fixed 600ms window, while exits/removals/shutdown flush synchronously. This
//! planner owns only the pending-timer bookkeeping; the embedding service owns
//! the actual timer, SQLite write and terminal snapshot lookup.

use std::collections::HashSet;
use std::time::Duration;

/// Fixed throttle window used by `PERSIST_THROTTLE_MS` in TypeScript.
pub const TERMINAL_PERSIST_THROTTLE: Duration = Duration::from_millis(600);

/// Dedupes pending persistence timers and suppresses timer callbacks that lose
/// a race to a synchronous flush.
#[derive(Debug, Default)]
pub struct TerminalPersistencePlanner {
    pending: HashSet<String>,
}

impl TerminalPersistencePlanner {
    /// Records one output change. Returns true only when the embedding service
    /// must start a new throttled timer for this terminal.
    pub fn schedule_data(&mut self, terminal_id: &str) -> bool {
        self.pending.insert(terminal_id.to_string())
    }

    /// Completes a timer. True means the timer was still pending and the caller
    /// must persist the latest snapshot; false means a flush/shutdown already
    /// cancelled it and no duplicate write may occur.
    pub fn complete_timer(&mut self, terminal_id: &str) -> bool {
        self.pending.remove(terminal_id)
    }

    /// Cancels a pending timer before a synchronous exit/removal flush. The
    /// caller still performs the flush itself whenever a snapshot exists.
    pub fn cancel_pending(&mut self, terminal_id: &str) -> bool {
        self.pending.remove(terminal_id)
    }

    /// Drops every pending timer during shutdown; the caller flushes active
    /// terminal snapshots explicitly.
    pub fn clear(&mut self) {
        self.pending.clear();
    }

    pub fn is_pending(&self, terminal_id: &str) -> bool {
        self.pending.contains(terminal_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_changes_share_one_window_until_the_timer_completes() {
        let mut planner = TerminalPersistencePlanner::default();
        assert!(planner.schedule_data("t"));
        assert!(!planner.schedule_data("t"));
        assert!(planner.complete_timer("t"));
        assert!(planner.schedule_data("t"));
    }

    #[test]
    fn synchronous_flush_suppresses_the_pending_timer_callback() {
        let mut planner = TerminalPersistencePlanner::default();
        assert!(planner.schedule_data("t"));
        assert!(planner.cancel_pending("t"));
        assert!(!planner.complete_timer("t"));
    }

    #[test]
    fn clear_suppresses_all_pending_shutdown_timers() {
        let mut planner = TerminalPersistencePlanner::default();
        planner.schedule_data("one");
        planner.schedule_data("two");
        planner.clear();
        assert!(!planner.complete_timer("one"));
        assert!(!planner.complete_timer("two"));
        assert!(!planner.is_pending("one"));
    }
}
