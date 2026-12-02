pub mod ownership_handoff;
pub mod publication_bridge;
pub mod runtime_orchestrator;
pub mod scheduler_tick;

use serde::Serialize;
use serde_json::Value;

pub const AUTOMATION_DEADLINE_MS: u64 = 10 * 60 * 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LeasePhase {
    Free,
    Reserved,
    Starting,
    Attached,
    Cancelling,
    Terminalizing,
    Released,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TerminalStatus {
    Completed,
    Failed,
    Cancelled,
}

impl TerminalStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PendingTerminal {
    status: TerminalStatus,
    error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PendingAdmissionError {
    code: Option<String>,
    message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LedgerDecision {
    Occupy {
        execution_id: String,
    },
    StartDeadline {
        delay_ms: u64,
    },
    ClearDeadline,
    PersistStatus {
        status: String,
        error: Option<String>,
    },
    PublishExecution,
    SettleAdmission,
    RejectAdmission {
        code: Option<String>,
        message: String,
    },
    RequestAbort {
        session_id: String,
    },
    DisposeSession {
        session_id: String,
    },
    /// The store attach update is a no-op outside `claimed`; the following publish is the
    /// readback of the unchanged execution row. The lease still learns the in-memory session id.
    AttachSessionNoop {
        session_id: String,
    },
    Release,
    KeepOccupied,
    ScheduleNext,
}

/// Pure shadow model of the in-memory automation lease. The persisted execution row is only an
/// effect (`PersistStatus`); this lease is the global slot that must remain occupied while runtime
/// validation, session cleanup, admission, cancellation, and terminal persistence are in flight.
#[derive(Debug, Clone)]
pub struct AutomationActiveLedger {
    occupied: bool,
    ever_released: bool,
    startup_started: bool,
    terminalizing: bool,
    admission_settled: bool,
    deadline_active: bool,
    service_open: bool,
    stopped: bool,
    execution_id: Option<String>,
    automation_id: Option<String>,
    session_id: Option<String>,
    cancellation_reason: Option<String>,
    pending_terminal: Option<PendingTerminal>,
    pending_admission_error: Option<PendingAdmissionError>,
}

impl Default for AutomationActiveLedger {
    fn default() -> Self {
        Self {
            occupied: false,
            ever_released: false,
            startup_started: false,
            terminalizing: false,
            admission_settled: false,
            deadline_active: false,
            service_open: true,
            stopped: false,
            execution_id: None,
            automation_id: None,
            session_id: None,
            cancellation_reason: None,
            pending_terminal: None,
            pending_admission_error: None,
        }
    }
}

impl AutomationActiveLedger {
    pub fn phase(&self) -> LeasePhase {
        if !self.occupied {
            return if self.ever_released {
                LeasePhase::Released
            } else {
                LeasePhase::Free
            };
        }
        if self.terminalizing {
            return LeasePhase::Terminalizing;
        }
        if self.cancellation_reason.is_some() {
            return LeasePhase::Cancelling;
        }
        if self.session_id.is_some() {
            return LeasePhase::Attached;
        }
        if self.startup_started {
            return LeasePhase::Starting;
        }
        LeasePhase::Reserved
    }

    pub fn snapshot(&self) -> Value {
        serde_json::json!({
          "phase": self.phase(),
          "occupied": self.occupied,
          "terminalizing": self.terminalizing,
          "admission": if self.admission_settled { "settled" } else { "pending" },
          "sessionId": self.session_id,
          "cancellationReason": self.cancellation_reason,
          "serviceOpen": self.service_open,
        })
    }

    pub fn execution_id(&self) -> Option<&str> {
        self.execution_id.as_deref()
    }

    /// Reserves the global slot synchronously before any async validation or session creation.
    pub fn reserve(
        &mut self,
        execution_id: &str,
        automation_id: &str,
        window_open: bool,
    ) -> Vec<LedgerDecision> {
        if self.occupied {
            return vec![LedgerDecision::KeepOccupied];
        }
        if !window_open || self.stopped {
            return vec![
                persist_status("cancelled", Some("Modus is not open.")),
                LedgerDecision::PublishExecution,
                LedgerDecision::RejectAdmission {
                    code: Some("window-closed".to_string()),
                    message: "Open Praxis to run an automation.".to_string(),
                },
            ];
        }
        self.occupied = true;
        self.execution_id = Some(execution_id.to_string());
        self.automation_id = Some(automation_id.to_string());
        self.deadline_active = true;
        vec![
            LedgerDecision::Occupy {
                execution_id: execution_id.to_string(),
            },
            LedgerDecision::StartDeadline {
                delay_ms: AUTOMATION_DEADLINE_MS,
            },
        ]
    }

    pub fn begin_startup(&mut self) {
        if self.occupied && self.session_id.is_none() {
            self.startup_started = true;
        }
    }

    /// Cancellation is lease state first. Abort is requested only when a session id was already
    /// attached; a cancellation that happens earlier must never gain an abort retroactively.
    pub fn cancel_requested(&mut self, reason: &str) -> Vec<LedgerDecision> {
        if !self.occupied || self.terminalizing || self.cancellation_reason.is_some() {
            return Vec::new();
        }
        self.cancellation_reason = Some(reason.to_string());
        let mut decisions = Vec::new();
        if self.deadline_active {
            self.deadline_active = false;
            decisions.push(LedgerDecision::ClearDeadline);
        }
        decisions.push(persist_status("cancelling", Some(reason)));
        decisions.push(LedgerDecision::PublishExecution);
        if let Some(session_id) = &self.session_id {
            decisions.push(LedgerDecision::RequestAbort {
                session_id: session_id.clone(),
            });
        }
        decisions
    }

    pub fn window_closed(&mut self, reason: &str) -> Vec<LedgerDecision> {
        self.service_open = false;
        self.cancel_requested(reason)
    }

    pub fn service_stopped(&mut self, reason: &str) -> Vec<LedgerDecision> {
        self.service_open = false;
        self.stopped = true;
        self.cancel_requested(reason)
    }

    /// Session attachment can win the race with a cancellation that happened while `create` was
    /// pending. The lease still learns the in-memory session id and settles admission after the
    /// publish, but the store transition itself is a no-op when cancellation already moved the
    /// persisted row out of `claimed`; in that case the publish exposes the readback status.
    pub fn session_attached(&mut self, session_id: &str) -> Vec<LedgerDecision> {
        if !self.occupied || self.terminalizing || self.session_id.is_some() {
            return Vec::new();
        }
        self.session_id = Some(session_id.to_string());
        self.admission_settled = true;
        let mut decisions = Vec::new();
        if self.cancellation_reason.is_some() {
            decisions.push(LedgerDecision::AttachSessionNoop {
                session_id: session_id.to_string(),
            });
        } else {
            decisions.push(persist_status("running", None));
        }
        decisions.push(LedgerDecision::PublishExecution);
        decisions.push(LedgerDecision::SettleAdmission);
        decisions
    }

    pub fn question_pending(&self, session_id: &str) -> Vec<LedgerDecision> {
        if !self.occupied || self.terminalizing || self.session_id.as_deref() != Some(session_id) {
            return Vec::new();
        }
        vec![
            persist_status("waiting_for_you", None),
            LedgerDecision::PublishExecution,
        ]
    }

    /// Models the prompt-settled path through the first terminal persistence attempt. The lease is
    /// released only by `terminal_persisted`; a persistence failure keeps it occupied fail-closed.
    pub fn turn_settled(&mut self, outcome: &str, error: Option<&str>) -> Vec<LedgerDecision> {
        if !self.occupied || self.terminalizing {
            return Vec::new();
        }
        self.terminalizing = true;
        let mut decisions = self.clear_deadline_decision();
        let terminal = if self.cancellation_reason.is_some() || outcome == "aborted" {
            PendingTerminal {
                status: TerminalStatus::Cancelled,
                error: self.cancellation_reason.clone(),
            }
        } else if outcome == "ok" {
            PendingTerminal {
                status: TerminalStatus::Completed,
                error: None,
            }
        } else if outcome == "blocked" {
            PendingTerminal {
                status: TerminalStatus::Failed,
                error: Some("The automation stopped while waiting for confirmation.".to_string()),
            }
        } else {
            PendingTerminal {
                status: TerminalStatus::Failed,
                error: Some(error.unwrap_or("The automation run failed.").to_string()),
            }
        };
        decisions.push(persist_status(
            terminal.status.as_str(),
            terminal.error.as_deref(),
        ));
        self.pending_terminal = Some(terminal);
        decisions
    }

    /// Models `failBeforePrompt` before a session exists or after one was attached. Cancellation in
    /// this path does not write the cancellation reason to the terminal row in the current service.
    pub fn fail_before_prompt(&mut self, code: Option<&str>, message: &str) -> Vec<LedgerDecision> {
        if !self.occupied || self.terminalizing {
            return Vec::new();
        }
        self.terminalizing = true;
        let mut decisions = self.clear_deadline_decision();
        if !self.admission_settled {
            self.pending_admission_error = Some(PendingAdmissionError {
                code: code.map(str::to_string),
                message: message.to_string(),
            });
        }
        let terminal = if self.cancellation_reason.is_some() {
            PendingTerminal {
                status: TerminalStatus::Cancelled,
                error: None,
            }
        } else {
            PendingTerminal {
                status: TerminalStatus::Failed,
                error: Some(message.to_string()),
            }
        };
        if let Some(session_id) = &self.session_id {
            decisions.push(LedgerDecision::DisposeSession {
                session_id: session_id.clone(),
            });
        } else {
            decisions.push(persist_status(
                terminal.status.as_str(),
                terminal.error.as_deref(),
            ));
        }
        self.pending_terminal = Some(terminal);
        decisions
    }

    /// Special pre-prompt path after attach: cancellation error is preserved and the session is
    /// disposed before the cancelled row is persisted. Admission has normally already settled.
    pub fn cancel_after_attach_before_prompt(&mut self) -> Vec<LedgerDecision> {
        if !self.occupied || self.terminalizing || self.session_id.is_none() {
            return Vec::new();
        }
        self.terminalizing = true;
        let mut decisions = self.clear_deadline_decision();
        let terminal = PendingTerminal {
            status: TerminalStatus::Cancelled,
            error: self.cancellation_reason.clone(),
        };
        decisions.push(LedgerDecision::DisposeSession {
            session_id: self.session_id.clone().unwrap_or_default(),
        });
        self.pending_terminal = Some(terminal);
        decisions
    }

    pub fn cleanup_succeeded(&mut self) -> Vec<LedgerDecision> {
        if !self.terminalizing || self.session_id.is_none() {
            return Vec::new();
        }
        let Some(terminal) = &self.pending_terminal else {
            return Vec::new();
        };
        vec![persist_status(
            terminal.status.as_str(),
            terminal.error.as_deref(),
        )]
    }

    pub fn cleanup_failed(&mut self, message: &str) -> Vec<LedgerDecision> {
        if !self.occupied {
            return Vec::new();
        }
        self.terminalizing = false;
        self.pending_terminal = None;
        vec![
            persist_status("cleanup_failed", Some(message)),
            LedgerDecision::PublishExecution,
            LedgerDecision::KeepOccupied,
        ]
    }

    pub fn terminal_persisted(&mut self) -> Vec<LedgerDecision> {
        if !self.terminalizing || self.pending_terminal.is_none() {
            return Vec::new();
        }
        let mut decisions = vec![LedgerDecision::PublishExecution];
        if !self.admission_settled
            && let Some(error) = self.pending_admission_error.take()
        {
            self.admission_settled = true;
            decisions.push(LedgerDecision::RejectAdmission {
                code: error.code,
                message: error.message,
            });
        }
        self.release_lease();
        decisions.push(LedgerDecision::Release);
        if self.service_open && !self.stopped {
            decisions.push(LedgerDecision::ScheduleNext);
        }
        decisions
    }

    pub fn terminal_persist_failed(&mut self, message: &str) -> Vec<LedgerDecision> {
        if !self.terminalizing || self.pending_terminal.is_none() {
            return Vec::new();
        }
        self.terminalizing = false;
        self.pending_terminal = None;
        let mut decisions = Vec::new();
        if !self.admission_settled
            && let Some(error) = self.pending_admission_error.take()
        {
            self.admission_settled = true;
            decisions.push(LedgerDecision::RejectAdmission {
                code: error.code,
                message: error.message,
            });
        }
        decisions.push(persist_status("cleanup_failed", Some(message)));
        decisions.push(LedgerDecision::PublishExecution);
        decisions.push(LedgerDecision::KeepOccupied);
        decisions
    }

    fn clear_deadline_decision(&mut self) -> Vec<LedgerDecision> {
        if self.deadline_active {
            self.deadline_active = false;
            vec![LedgerDecision::ClearDeadline]
        } else {
            Vec::new()
        }
    }

    fn release_lease(&mut self) {
        self.occupied = false;
        self.ever_released = true;
        self.startup_started = false;
        self.terminalizing = false;
        self.admission_settled = false;
        self.deadline_active = false;
        self.execution_id = None;
        self.automation_id = None;
        self.session_id = None;
        self.cancellation_reason = None;
        self.pending_terminal = None;
        self.pending_admission_error = None;
    }
}

fn persist_status(status: &str, error: Option<&str>) -> LedgerDecision {
    LedgerDecision::PersistStatus {
        status: status.to_string(),
        error: error.map(str::to_string),
    }
}
