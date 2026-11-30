//! pi-independent prompt queue ledger.
//!
//! Port of `apps/desktop/src/main/agent/prompt-queue-ledger.ts`. The host owns
//! pi's private queue arrays, async turn serialization and release callbacks;
//! this state machine owns entry identity, visible ordering, state transitions
//! and snapshot notifications. Message values are opaque handles and are
//! compared by equality, never by display text.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EntryState {
    Pending,
    Capturing,
    Queued,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueuedPromptItem {
    pub id: String,
    pub delivery: String,
    /// What the user typed (not the composed turn message).
    pub text: String,
    pub image_count: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PromptQueueEntry<P, M> {
    pub item: QueuedPromptItem,
    pub payload: P,
    pub state: EntryState,
    pub message: Option<M>,
}

pub struct PromptQueueLedger<P, M, OnChange>
where
    M: PartialEq,
    OnChange: FnMut(Vec<QueuedPromptItem>),
{
    entries: Vec<PromptQueueEntry<P, M>>,
    capturing: Option<String>,
    on_change: OnChange,
}

impl<P, M, OnChange> PromptQueueLedger<P, M, OnChange>
where
    M: PartialEq,
    OnChange: FnMut(Vec<QueuedPromptItem>),
{
    pub fn new(on_change: OnChange) -> Self {
        Self {
            entries: Vec::new(),
            capturing: None,
            on_change,
        }
    }

    /// Visible queue, in arrival order.
    pub fn items(&self) -> Vec<QueuedPromptItem> {
        self.entries
            .iter()
            .map(|entry| entry.item.clone())
            .collect()
    }

    pub fn has(&self, id: &str) -> bool {
        self.entries.iter().any(|entry| entry.item.id == id)
    }

    /// Show a prompt in the queue the moment it arrives (before pi has it).
    pub fn add(&mut self, item: QueuedPromptItem, payload: P) -> Result<(), String> {
        if self.has(&item.id) {
            return Err(format!("Queued prompt {} already exists.", item.id));
        }
        self.entries.push(PromptQueueEntry {
            item,
            payload,
            state: EntryState::Pending,
            message: None,
        });
        self.notify();
        Ok(())
    }

    pub fn state_of(&self, id: &str) -> Option<EntryState> {
        self.entries
            .iter()
            .find(|entry| entry.item.id == id)
            .map(|entry| entry.state)
    }

    pub fn contains_id(&self, id: &str) -> bool {
        self.has(id)
    }

    pub fn begin_capture(&mut self, id: &str) -> bool {
        let Some(index) = self.index_of(id) else {
            return false;
        };
        self.entries[index].state = EntryState::Capturing;
        self.capturing = Some(id.to_owned());
        true
    }

    pub fn end_capture(&mut self, id: &str) -> bool {
        if self.index_of(id).is_none() {
            return false;
        }
        if self.capturing.as_deref() == Some(id) {
            self.capturing = None;
        }
        true
    }

    /// Mark pi's enqueued object for the prompt currently being handed off.
    /// Returns whether the object was captured.
    pub fn capture(&mut self, delivery: &str, message: M) -> bool {
        let Some(capturing) = self.capturing.clone() else {
            return false;
        };
        let Some(index) = self.index_of(&capturing) else {
            return false;
        };
        let entry = &mut self.entries[index];
        if entry.message.is_some() || entry.item.delivery != delivery {
            return false;
        }
        entry.message = Some(message);
        entry.state = EntryState::Queued;
        true
    }

    /**
     * Remove one queued prompt by id. `remove_queued` performs the host queue
     * splice for a queued entry and returns whether the exact message handle
     * was still held there. Pending entries never reach that callback.
     */
    pub fn remove_with(
        &mut self,
        id: &str,
        remove_queued: impl FnOnce(&PromptQueueEntry<P, M>) -> bool,
    ) -> bool {
        let Some(index) = self.index_of(id) else {
            return false;
        };
        if self.entries[index].state == EntryState::Capturing {
            return false;
        }
        if self.entries[index].state == EntryState::Queued && !remove_queued(&self.entries[index]) {
            return false;
        }
        self.drop_index(index);
        true
    }

    /**
     * pi is about to show a user message (its `message_start`). Returns the
     * payload of the queued prompt that message delivers, if any. `role` is
     * supplied separately because the message handle itself is opaque here.
     */
    pub fn consume(&mut self, role: &str, message: &M) -> Option<P> {
        if role != "user" {
            return None;
        }
        let mut index = self.entries.iter().position(|candidate| {
            candidate.state == EntryState::Queued && candidate.message.as_ref() == Some(message)
        });
        // pi skipped the queue (the turn ended before the hand-off) and is
        // sending the prompt being delivered right now as a fresh turn.
        if index.is_none()
            && let Some(capturing) = self.capturing.clone()
            && let Some(capturing_index) = self.index_of(&capturing)
            && self.entries[capturing_index].message.is_none()
        {
            index = Some(capturing_index);
        }
        let index = index?;
        let entry_id = self.entries[index].item.id.clone();
        // Claimed while pi still runs its prompt() as a fresh turn: let the
        // next queued prompt go, and stop deliver() reporting it again.
        self.entries[index].state = EntryState::Queued;
        if self.capturing.as_deref() == Some(entry_id.as_str()) {
            self.capturing = None;
        }
        let entry = self.entries.remove(index);
        self.notify();
        Some(entry.payload)
    }

    /// After pi's turn ends: forget entries pi no longer holds (nothing to send).
    pub fn reconcile(&mut self, is_held: impl Fn(&M) -> bool) {
        let before = self.entries.len();
        self.entries.retain(|entry| {
            entry.state != EntryState::Queued || entry.message.as_ref().is_some_and(&is_held)
        });
        if self.entries.len() != before {
            self.notify();
        }
    }

    /**
     * Stop: hand back every prompt still waiting, in arrival order, and forget
     * them. The caller clears pi's own queues; entries not yet handed to pi
     * never reach it (delivery sees them gone).
     */
    pub fn drain(&mut self) -> Vec<P> {
        let entries = std::mem::take(&mut self.entries);
        self.capturing = None;
        let had = !entries.is_empty();
        let payloads = entries.into_iter().map(|entry| entry.payload).collect();
        if had {
            self.notify();
        }
        payloads
    }

    /// Forget everything (session disposed); returns whether anything was shown.
    pub fn clear(&mut self) -> bool {
        let had = !self.entries.is_empty();
        self.entries.clear();
        self.capturing = None;
        if had {
            self.notify();
        }
        had
    }

    /// Remove an entry that is still known to the ledger.
    pub fn drop_id(&mut self, id: &str) -> bool {
        let Some(index) = self.index_of(id) else {
            return false;
        };
        self.drop_index(index);
        true
    }

    fn index_of(&self, id: &str) -> Option<usize> {
        self.entries.iter().position(|entry| entry.item.id == id)
    }

    fn drop_index(&mut self, index: usize) {
        let entry = self.entries.remove(index);
        if self.capturing.as_deref() == Some(entry.item.id.as_str()) {
            self.capturing = None;
        }
        self.notify();
    }

    fn notify(&mut self) {
        let items = self.items();
        (self.on_change)(items);
    }
}
