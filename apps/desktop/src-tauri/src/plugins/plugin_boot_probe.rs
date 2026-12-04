use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

pub const PLUGIN_BOOT_PROBE_REPORT_FILE: &str = "plugin-boot-probe.json";
const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

pub fn report_path() -> PathBuf {
    crate::plugins::ui_language::user_data_dir().join(PLUGIN_BOOT_PROBE_REPORT_FILE)
}

fn now_epoch() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn failure_report(failure: &str, diagnosis: Vec<String>) -> Value {
    json!({
      "schemaVersion": 1,
      "outcome": "failed",
      "bootUnderCsp": true,
      "packaged": true,
      "seccompNegative": false,
      "failure": failure,
      "diagnosis": diagnosis,
      "probeEpoch": now_epoch(),
    })
}

fn write_report(report: &Value) -> std::io::Result<()> {
    let path = report_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension(format!("json-{}-tmp", std::process::id()));
    fs::write(
        &temporary,
        serde_json::to_vec_pretty(report).map_err(std::io::Error::other)?,
    )?;
    fs::rename(&temporary, &path)
}

fn finish_report(mut report: Value, stderr: &[u8]) -> Value {
    if let Some(object) = report.as_object_mut() {
        object.insert("bootUnderCsp".into(), Value::Bool(true));
        object.insert("packaged".into(), Value::Bool(true));
        object.insert("probeEpoch".into(), json!(now_epoch()));
        let stderr = String::from_utf8_lossy(stderr);
        let tail = stderr
            .lines()
            .rev()
            .take(12)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n");
        if !tail.is_empty() {
            object.insert("stderrTail".into(), Value::String(tail));
        }
    }
    report
}

#[cfg(target_os = "linux")]
fn execute_probe(resources: Option<&Path>) -> Value {
    let Some(resources) = resources else {
        return failure_report(
            "packaged-resources-unavailable",
            vec!["resource directory with sidecar/bin layout was not found".into()],
        );
    };
    let supervisor = resources
        .join("bin")
        .join("modus-plugin-execution-supervisor");
    let worker = resources.join("bin").join("modus-plugin-worker");
    let mut missing = Vec::new();
    if !supervisor.is_file() {
        missing.push("missing-modus-plugin-execution-supervisor".into());
    }
    if !worker.is_file() {
        missing.push("missing-modus-plugin-worker".into());
    }
    if !missing.is_empty() {
        return failure_report("packaged-probe-binaries-unavailable", missing);
    }

    let mut command = Command::new(&supervisor);
    command
        .arg("--boot-probe")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());
    crate::plugins::hide_console_window(&mut command);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            return failure_report("probe-spawn-failed", vec![format!("{error}")]);
        }
    };

    let deadline = std::time::Instant::now() + PROBE_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return failure_report(
                    "probe-timed-out",
                    vec![format!("timeout={PROBE_TIMEOUT:?}")],
                );
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return failure_report("probe-wait-failed", vec![format!("{error}")]);
            }
        }
    }
    let output = match child.wait_with_output() {
        Ok(output) => output,
        Err(error) => return failure_report("probe-output-unavailable", vec![format!("{error}")]),
    };
    let report = match serde_json::from_slice::<Value>(&output.stdout) {
        Ok(report) if report.is_object() => finish_report(report, &output.stderr),
        _ => failure_report(
            "probe-report-invalid",
            vec![
                String::from_utf8_lossy(&output.stdout)
                    .chars()
                    .take(512)
                    .collect(),
            ],
        ),
    };
    if !output.status.success() {
        return failure_report(
            "probe-process-failed",
            vec![
                format!("exit-status={:?}", output.status),
                report.to_string(),
            ],
        );
    }
    report
}

#[cfg(not(target_os = "linux"))]
fn execute_probe(_resources: Option<&Path>) -> Value {
    failure_report(
        "unsupported-platform",
        vec!["linux-packaged-boot-probe-required".into()],
    )
}

/// Executes the packaged Linux boot probe without making application startup
/// depend on plugin admission. The structured result is the fail-closed input
/// for the session's external execution gate.
pub fn run_packaged_boot_probe(resources: Option<&Path>) {
    // A stale pass must never survive a newer boot whose probe or report write
    // fails: external execution treats a missing report as fail-closed.
    let _ = fs::remove_file(report_path());
    let report = execute_probe(resources);
    let outcome = report
        .get("outcome")
        .and_then(Value::as_str)
        .unwrap_or("invalid")
        .to_owned();
    match write_report(&report) {
        Ok(()) => log::info!(
            "[plugin-boot-probe] outcome={} report={}",
            outcome,
            report_path().display()
        ),
        Err(error) => log::warn!(
            "[plugin-boot-probe] outcome={} report-write-failed={} path={}",
            outcome,
            error,
            report_path().display()
        ),
    }
}

pub fn security_summary() -> Value {
    let path = report_path();
    let Ok(contents) = fs::read_to_string(&path) else {
        return json!({"state":"missing","path":path});
    };
    match serde_json::from_str::<Value>(&contents) {
        Ok(report) => {
            let outcome = report
                .get("outcome")
                .and_then(Value::as_str)
                .unwrap_or("invalid");
            json!({
              "state": outcome,
              "path": path,
              "seccompNegative": report.get("seccompNegative").and_then(Value::as_bool).unwrap_or(false),
              "bootUnderCsp": report.get("bootUnderCsp").and_then(Value::as_bool).unwrap_or(false),
              "failure": report.get("failure").cloned().unwrap_or(Value::Null),
            })
        }
        Err(_) => json!({"state":"invalid","path":path}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_report_is_structured_and_csp_marked() {
        let report = failure_report("test", vec!["diagnostic".into()]);
        assert_eq!(report["schemaVersion"], 1);
        assert_eq!(report["outcome"], "failed");
        assert_eq!(report["bootUnderCsp"], true);
        assert_eq!(report["seccompNegative"], false);
    }
}
