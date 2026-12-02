//! Persistence timing policy for terminal scrollback snapshots.
//!
//! TypeScript coalesces output bursts into one SQLite upsert per terminal per
//! fixed 600ms window, while exits/removals/shutdown flush synchronously. This
//! planner owns only the pending-timer bookkeeping; the embedding service owns
//! the actual timer, SQLite write and terminal snapshot lookup.

use std::collections::HashSet;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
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

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

type PersistCallback = Arc<dyn Fn(&str) + Send + Sync>;

/// Throttled timer owner for terminal persistence.
///
/// The callback intentionally receives only the terminal id: when the timer
/// fires, the embedding service must look up and persist the latest snapshot,
/// not the output that happened to exist when the change was first scheduled.
/// Timer threads are detached so, like Node's `timer.unref()`, they never keep
/// the host process alive by themselves.
#[derive(Clone)]
pub struct TerminalPersistenceScheduler {
    planner: Arc<Mutex<TerminalPersistencePlanner>>,
    persist: PersistCallback,
    throttle: Duration,
}

impl TerminalPersistenceScheduler {
    pub fn new(persist: impl Fn(&str) + Send + Sync + 'static) -> Self {
        Self::with_throttle(persist, TERMINAL_PERSIST_THROTTLE)
    }

    pub(crate) fn with_throttle(
        persist: impl Fn(&str) + Send + Sync + 'static,
        throttle: Duration,
    ) -> Self {
        Self {
            planner: Arc::new(Mutex::new(TerminalPersistencePlanner::default())),
            persist: Arc::new(persist),
            throttle,
        }
    }

    /// Starts one timer per terminal per throttle window. Repeated output
    /// changes while that timer is pending only feed the latest snapshot.
    pub fn schedule_data(&self, terminal_id: &str) {
        if !lock(&self.planner).schedule_data(terminal_id) {
            crate::rollout::persistence_scheduled(true);
            return;
        }
        crate::rollout::persistence_scheduled(false);
        let terminal_id = terminal_id.to_string();
        let planner = self.planner.clone();
        let persist = self.persist.clone();
        let throttle = self.throttle;
        thread::spawn(move || {
            thread::sleep(throttle);
            if lock(&planner).complete_timer(&terminal_id) {
                crate::rollout::persistence_flush("throttle");
                persist(&terminal_id);
            }
        });
    }

    /// Suppresses a pending timer when the caller performs a synchronous flush.
    pub fn cancel_pending(&self, terminal_id: &str) -> bool {
        lock(&self.planner).cancel_pending(terminal_id)
    }

    /// Suppresses all pending timer callbacks during shutdown.
    pub fn clear(&self) {
        lock(&self.planner).clear();
    }

    pub fn is_pending(&self, terminal_id: &str) -> bool {
        lock(&self.planner).is_pending(terminal_id)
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

    #[test]
    fn scheduler_coalesces_repeated_data_until_the_timer_fires() {
        let (sender, receiver) = std::sync::mpsc::channel();
        let scheduler = TerminalPersistenceScheduler::with_throttle(
            move |terminal_id| sender.send(terminal_id.to_string()).unwrap(),
            Duration::from_millis(20),
        );
        scheduler.schedule_data("t");
        scheduler.schedule_data("t");
        assert_eq!(
            receiver.recv_timeout(Duration::from_millis(500)).unwrap(),
            "t"
        );
        assert!(receiver.recv_timeout(Duration::from_millis(80)).is_err());
    }

    #[test]
    fn scheduler_cancellation_suppresses_the_pending_callback() {
        let (sender, receiver) = std::sync::mpsc::channel();
        let scheduler = TerminalPersistenceScheduler::with_throttle(
            move |terminal_id| sender.send(terminal_id.to_string()).unwrap(),
            Duration::from_millis(20),
        );
        scheduler.schedule_data("t");
        assert!(scheduler.cancel_pending("t"));
        assert!(receiver.recv_timeout(Duration::from_millis(100)).is_err());
    }

    #[test]
    fn scheduler_clear_suppresses_all_pending_callbacks() {
        let (sender, receiver) = std::sync::mpsc::channel();
        let scheduler = TerminalPersistenceScheduler::with_throttle(
            move |terminal_id| sender.send(terminal_id.to_string()).unwrap(),
            Duration::from_millis(20),
        );
        scheduler.schedule_data("one");
        scheduler.schedule_data("two");
        scheduler.clear();
        assert!(receiver.recv_timeout(Duration::from_millis(100)).is_err());
    }
}
