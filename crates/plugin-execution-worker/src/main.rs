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
    let result = std::env::var(BOOTSTRAP_CHALLENGE_ENV)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "missing bootstrap challenge"))
        .and_then(|challenge| {
            run_bootstrap(
                SharedIo::new(io::stdin().lock()),
                SharedIo::new(io::stdout().lock()),
                &challenge,
            )
            .map_err(bootstrap_error_to_io)
        });
    if let Err(error) = result {
        eprintln!("worker bootstrap failure: handshake: {error}");
        std::process::exit(2);
    }
}
