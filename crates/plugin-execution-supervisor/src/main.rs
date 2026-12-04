use std::io::{self, BufReader, BufWriter};

use modus_plugin_execution_supervisor::serve_supervisor;

fn main() {
    #[cfg(target_os = "linux")]
    if std::env::args().any(|arg| arg == "--boot-probe") {
        // SAFETY: probe mode is selected before any threads are created in this
        // single-purpose process; the variable is required by the existing
        // negative seccomp probe path propagated to the worker.
        unsafe { std::env::set_var("MODUS_WORKER_ENFORCEMENT_PROBE", "1") };
        let report = modus_plugin_execution_supervisor::run_linux_boot_probe();
        match serde_json::to_string(&report) {
            Ok(json) => println!("{json}"),
            Err(_) => std::process::exit(2),
        }
        return;
    }

    #[cfg(target_os = "linux")]
    if std::env::args().any(|arg| arg == "--sec12-probe") {
        let report = modus_plugin_execution_supervisor::run_linux_sec12_probe();
        match serde_json::to_string(&report) {
            Ok(json) => println!("{json}"),
            Err(_) => std::process::exit(2),
        }
        return;
    }

    let stdin = io::stdin();
    let stdout = io::stdout();
    if serve_supervisor(BufReader::new(stdin.lock()), BufWriter::new(stdout.lock())).is_err() {
        std::process::exit(2);
    }
}
