use std::io;

use modus_plugin_execution_worker::{
    BOOTSTRAP_CHALLENGE_ENV, SharedIo, bootstrap_error_to_io, enforce_platform_lockdown,
    run_bootstrap,
};

fn main() {
    if let Err(error) = enforce_platform_lockdown() {
        eprintln!("worker bootstrap failure: lockdown: {error}");
        std::process::exit(2);
    }
    // Session-protocol readiness barrier: in session mode the worker emits a
    // fixed marker immediately after the post-exec lockdown (Landlock/seccomp
    // plus self-probes) is confirmed active in this exact process, before the
    // Hello handshake. The supervisor reads these exact bytes as kernel-ordered
    // proof that the controls precede any assessment it constructs; a worker
    // whose lockdown failed exits above and can never emit them. The marker is
    // outside the framed protocol and is consumed byte-exactly by the adapter
    // before framing begins.
    if std::env::var_os(modus_plugin_execution_worker::SESSION_PROTOCOL_ENV).is_some() {
        use io::Write;
        let mut stdout = io::stdout();
        if stdout
            .write_all(modus_plugin_execution_worker::CONTROLS_READY_MARKER)
            .and_then(|()| stdout.flush())
            .is_err()
        {
            std::process::exit(2);
        }
    }
    let result = std::env::var(BOOTSTRAP_CHALLENGE_ENV)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "missing bootstrap challenge"))
        .and_then(|challenge| {
            run_bootstrap(
                SharedIo::new(io::stdin()),
                SharedIo::new(io::stdout()),
                &challenge,
            )
            .map_err(bootstrap_error_to_io)
        });
    if let Err(error) = result {
        eprintln!("worker bootstrap failure: handshake: {error}");
        std::process::exit(2);
    }
}
