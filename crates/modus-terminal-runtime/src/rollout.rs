//! Bounded terminal rollout logging. Metadata only: counters, causes and
//! result kinds. Never include commands, cwd, output, terminal ids, tokens or
//! paths in these lines.

use std::sync::atomic::{AtomicU64, Ordering};

const LOG_EVERY: u64 = 25;

struct CountedEvent {
    count: AtomicU64,
    label: &'static str,
}

impl CountedEvent {
    const fn new(label: &'static str) -> Self {
        Self {
            count: AtomicU64::new(0),
            label,
        }
    }

    fn record(&self) {
        let count = self.count.fetch_add(1, Ordering::Relaxed) + 1;
        if count == 1 || count % LOG_EVERY == 0 {
            log::info!("[terminal-rollout] {} count={count}", self.label);
        }
    }
}

static SCHEDULED: CountedEvent = CountedEvent::new("persistence scheduled");
static COALESCED: CountedEvent = CountedEvent::new("persistence coalesced");
static THROTTLE_FLUSH: CountedEvent = CountedEvent::new("persistence flush reason=throttle");
static EXIT_FLUSH: CountedEvent = CountedEvent::new("persistence flush reason=exit");
static REMOVAL_FLUSH: CountedEvent = CountedEvent::new("persistence flush reason=removal");
static SHUTDOWN_FLUSH: CountedEvent = CountedEvent::new("persistence flush reason=shutdown");

pub(crate) fn persistence_scheduled(coalesced: bool) {
    if coalesced {
        COALESCED.record();
    } else {
        SCHEDULED.record();
    }
}

pub(crate) fn persistence_flush(reason: &'static str) {
    match reason {
        "throttle" => THROTTLE_FLUSH.record(),
        "exit" => EXIT_FLUSH.record(),
        "removal" => REMOVAL_FLUSH.record(),
        "shutdown" => SHUTDOWN_FLUSH.record(),
        _ => unreachable!("unknown terminal persistence flush reason"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counted_events_increment_without_terminal_metadata() {
        let event = CountedEvent::new("persistence flush reason=test");
        event.record();
        event.record();
        assert_eq!(event.count.load(Ordering::Relaxed), 2);
    }
}
