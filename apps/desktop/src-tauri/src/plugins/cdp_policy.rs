//! Production CDP policy reverse-RPC boundary.
//!
//! The wire adapter and decision wiring live in `modus-browser-policy-rpc` so
//! the controlled-browser harness exercises the same production Rust handler
//! instead of a TypeScript mirror.

pub use modus_browser_policy_rpc::start_cdp_policy_reverse_rpc;
