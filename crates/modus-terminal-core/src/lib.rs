//! Pure, IO-free core of the Modus terminal subsystem.
//!
//! Mirrors the state and wire contracts currently owned by
//! `apps/desktop/src/main/terminal/*` so a Rust terminal plugin can take over
//! the registry without changing the `terminal:*` IPC/event contracts. PTY
//! process lifecycle stays in `modus-pty-host`; the headless VT grid
//! (`@xterm/headless`) is intentionally not ported here.

pub mod agent_run;
pub mod command_policy;
pub mod contracts;
pub mod host_protocol;
pub mod ipc;
pub mod managed_process;
pub mod output;
pub mod registry;
pub mod text;
