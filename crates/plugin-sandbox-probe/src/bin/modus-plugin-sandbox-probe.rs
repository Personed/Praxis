use serde_json::{Map, Value, json};
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const OBSERVATION_PREFIX: &str = "MODUS_SEC12_OBSERVATION ";
const SUPERVISOR_TIMEOUT: Duration = Duration::from_secs(90);

fn usage() -> ! {
    eprintln!(
        "usage: modus-plugin-sandbox-probe [--supervisor PATH] [--output PATH]\n\nRuns the Linux SEC-12 worker probes through the packaged plugin execution supervisor and prints one structured JSON report."
    );
    std::process::exit(2);
}

fn parse_args() -> (Option<PathBuf>, Option<PathBuf>) {
    let mut supervisor = None;
    let mut output = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--supervisor" => {
                let Some(path) = args.next() else {
                    usage();
                };
                supervisor = Some(PathBuf::from(path));
            }
            "--output" => {
                let Some(path) = args.next() else {
                    usage();
                };
                output = Some(PathBuf::from(path));
            }
            "--help" | "-h" => usage(),
            _ => usage(),
        }
    }
    (supervisor, output)
}

fn default_supervisor() -> Result<PathBuf, String> {
    let current =
        std::env::current_exe().map_err(|error| format!("current exe unavailable: {error}"))?;
    let Some(directory) = current.parent() else {
        return Err("current executable has no parent directory".into());
    };
    Ok(directory.join("modus-plugin-execution-supervisor"))
}

fn run_supervisor(supervisor: &PathBuf) -> Result<std::process::Output, String> {
    let mut command = Command::new(supervisor);
    command
        .arg("--sec12-probe")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| format!("failed to spawn {}: {error}", supervisor.display()))?;
    let deadline = Instant::now() + SUPERVISOR_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "sec12 supervisor timed out after {SUPERVISOR_TIMEOUT:?}"
                ));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("sec12 supervisor wait failed: {error}"));
            }
        }
    }
    child
        .wait_with_output()
        .map_err(|error| format!("sec12 supervisor output unavailable: {error}"))
}

fn parse_observations(stderr: &[u8]) -> Vec<Value> {
    String::from_utf8_lossy(stderr)
        .lines()
        .filter_map(|line| line.strip_prefix(OBSERVATION_PREFIX))
        .filter_map(|payload| serde_json::from_str::<Value>(payload).ok())
        .collect()
}

fn scenario<'a>(report: &'a Value, name: &str) -> Option<&'a Value> {
    report
        .get("scenarios")
        .and_then(Value::as_array)
        .and_then(|scenarios| {
            scenarios
                .iter()
                .find(|scenario| scenario.get("scenario").and_then(Value::as_str) == Some(name))
        })
}

fn scenario_pass(report: &Value, name: &str) -> bool {
    scenario(report, name)
        .and_then(|scenario| scenario.get("bootstrap"))
        .and_then(Value::as_str)
        == Some("pass")
}

fn observations_for<'a>(observations: &'a [Value], probe: &str) -> Vec<&'a Value> {
    observations
        .iter()
        .filter(|observation| observation.get("probe").and_then(Value::as_str) == Some(probe))
        .collect()
}

fn scenario_exit_status<'a>(report: &'a Value, name: &str) -> Option<&'a Value> {
    scenario(report, name).and_then(|scenario| scenario.get("exitStatus"))
}

#[cfg(target_os = "linux")]
fn expected_sigsys_signal() -> i64 {
    libc::SIGSYS as i64
}

#[cfg(not(target_os = "linux"))]
fn expected_sigsys_signal() -> i64 {
    31
}

fn exit_status_is_sigsys(exit_status: Option<&Value>) -> bool {
    exit_status.is_some_and(|status| {
        status.get("kind").and_then(Value::as_str) == Some("signal")
            && status.get("signal").and_then(Value::as_i64) == Some(expected_sigsys_signal())
    })
}

fn exit_status_is_clean_exit(exit_status: Option<&Value>) -> bool {
    exit_status.is_some_and(|status| {
        status.get("kind").and_then(Value::as_str) == Some("exit")
            && status.get("code").and_then(Value::as_i64) == Some(0)
            && status.get("signal") == Some(&Value::Null)
    })
}

#[cfg(target_os = "linux")]
fn landlock_errno_values() -> (i64, i64) {
    (libc::EACCES as i64, libc::EPERM as i64)
}

#[cfg(not(target_os = "linux"))]
fn landlock_errno_values() -> (i64, i64) {
    (13, 1)
}

fn landlock_denial_errno(errno: &Value) -> bool {
    let (eacces, eperm) = landlock_errno_values();
    errno
        .as_i64()
        .is_some_and(|value| value == eacces || value == eperm)
}

fn fs_probe_report(
    probe: &str,
    observations: &[Value],
    bootstrap_pass: bool,
    exit_status: Option<&Value>,
) -> Value {
    let matching = observations_for(observations, probe);
    let result = matching.iter().find_map(|observation| {
        let observed = observation.get("observed").and_then(Value::as_str)?;
        (observed != "attempt").then(|| {
            (
                observed,
                observation.get("errno").cloned().unwrap_or(Value::Null),
            )
        })
    });
    let (observed, errno) = result.unwrap_or(("missing", Value::Null));
    json!({
        "expected": "denied",
        "observed": observed,
        "errno": errno,
        "enforced": observed == "denied"
            && landlock_denial_errno(&errno)
            && bootstrap_pass
            && exit_status_is_clean_exit(exit_status),
        "workerObserved": observed != "missing",
        "bootstrap": if bootstrap_pass { "pass" } else { "failed-or-missing" },
        "exitStatus": exit_status.cloned().unwrap_or(Value::Null),
    })
}

fn fatal_probe_report(
    probe: &str,
    observations: &[Value],
    bootstrap_pass: bool,
    exit_status: Option<&Value>,
) -> Value {
    let matching = observations_for(observations, probe);
    let attempt = matching
        .iter()
        .any(|observation| observation.get("observed").and_then(Value::as_str) == Some("attempt"));
    let post = matching.iter().find_map(|observation| {
        let observed = observation.get("observed").and_then(Value::as_str)?;
        (observed != "attempt").then(|| {
            (
                observed,
                observation.get("errno").cloned().unwrap_or(Value::Null),
            )
        })
    });
    let (observed, errno, enforced) = if let Some((observed, errno)) = post {
        (observed, errno, false)
    } else if attempt && bootstrap_pass && exit_status_is_sigsys(exit_status) {
        ("denied-by-sigsys", Value::Null, true)
    } else if attempt {
        ("attempted-but-inconclusive", Value::Null, false)
    } else {
        ("missing", Value::Null, false)
    };
    json!({
        "expected": "denied-by-sigsys",
        "observed": observed,
        "errno": errno,
        "enforced": enforced,
        "workerObserved": attempt,
        "bootstrap": if bootstrap_pass { "pass" } else { "failed-or-missing" },
        "exitStatus": exit_status.cloned().unwrap_or(Value::Null),
    })
}

fn build_report(output: &std::process::Output) -> Result<Value, String> {
    let stdout = serde_json::from_slice::<Value>(&output.stdout).map_err(|error| {
        format!(
            "sec12 supervisor report is not valid JSON: {error}; stdout={}",
            String::from_utf8_lossy(&output.stdout)
                .chars()
                .take(512)
                .collect::<String>()
        )
    })?;
    let observations = parse_observations(&output.stderr);
    let filesystem_bootstrap = scenario_pass(&stdout, "filesystem");
    let socket_bootstrap = scenario_pass(&stdout, "socket");
    let exec_bootstrap = scenario_pass(&stdout, "exec");
    let mount_bootstrap = scenario_pass(&stdout, "mount");
    let filesystem_exit_status = scenario_exit_status(&stdout, "filesystem");
    let socket_exit_status = scenario_exit_status(&stdout, "socket");
    let exec_exit_status = scenario_exit_status(&stdout, "exec");
    let mount_exit_status = scenario_exit_status(&stdout, "mount");
    let probes = json!({
        "fsReadEtcPasswd": fs_probe_report("fs-read-etc-passwd", &observations, filesystem_bootstrap, filesystem_exit_status),
        "fsWriteOutsideScope": fs_probe_report("fs-write-outside-scope", &observations, filesystem_bootstrap, filesystem_exit_status),
        "socket": fatal_probe_report("socket", &observations, socket_bootstrap, socket_exit_status),
        "exec": fatal_probe_report("exec", &observations, exec_bootstrap, exec_exit_status),
        "mount": fatal_probe_report("mount", &observations, mount_bootstrap, mount_exit_status),
    });
    let probes_object = probes.as_object().expect("probe report object");
    let enforced_count = probes_object
        .values()
        .filter(|probe| probe.get("enforced").and_then(Value::as_bool) == Some(true))
        .count();
    let bootstrap_all_pass =
        filesystem_bootstrap && socket_bootstrap && exec_bootstrap && mount_bootstrap;
    let report_outcome = stdout
        .get("outcome")
        .and_then(Value::as_str)
        .unwrap_or("invalid");
    let outcome = if report_outcome == "no-go" {
        "no-go"
    } else if enforced_count == 5 && bootstrap_all_pass && output.status.success() {
        "pass"
    } else {
        "failed"
    };
    let mut root = Map::new();
    root.insert("schemaVersion".into(), 1.into());
    root.insert("outcome".into(), outcome.into());
    root.insert("probeSet".into(), "SEC-12-linux-worker".into());
    root.insert(
        "supervisorExitStatus".into(),
        format!("{:?}", output.status).into(),
    );
    root.insert(
        "platform".into(),
        stdout.get("platform").cloned().unwrap_or(Value::Null),
    );
    root.insert(
        "cgroupSelf".into(),
        stdout.get("cgroupSelf").cloned().unwrap_or(Value::Null),
    );
    root.insert(
        "delegatedRoot".into(),
        stdout.get("delegatedRoot").cloned().unwrap_or(Value::Null),
    );
    root.insert(
        "delegatedSubtreeControl".into(),
        stdout
            .get("delegatedSubtreeControl")
            .cloned()
            .unwrap_or(Value::Null),
    );
    root.insert(
        "workerCgroupPaths".into(),
        stdout
            .get("workerCgroupPaths")
            .cloned()
            .unwrap_or(Value::Null),
    );
    root.insert(
        "workerAppArmorLabels".into(),
        stdout
            .get("workerAppArmorLabels")
            .cloned()
            .unwrap_or(Value::Null),
    );
    root.insert(
        "scenarios".into(),
        stdout.get("scenarios").cloned().unwrap_or(Value::Null),
    );
    root.insert("probes".into(), probes);
    root.insert("workerObservations".into(), observations.into());
    if let Some(failure) = stdout.get("failure") {
        root.insert("supervisorFailure".into(), failure.clone());
    }
    if let Some(diagnosis) = stdout.get("diagnosis") {
        root.insert("diagnosis".into(), diagnosis.clone());
    }
    let stderr_tail = String::from_utf8_lossy(&output.stderr)
        .lines()
        .rev()
        .take(16)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join("\n");
    if !stderr_tail.is_empty() {
        root.insert("stderrTail".into(), stderr_tail.into());
    }
    Ok(Value::Object(root))
}

fn main() {
    let (supervisor, output_path) = parse_args();
    if std::env::consts::OS != "linux" {
        eprintln!("modus-plugin-sandbox-probe is Linux-only for SEC-12 enforcement");
        std::process::exit(2);
    }
    let result = (|| {
        let supervisor = match supervisor {
            Some(path) => path,
            None => default_supervisor()?,
        };
        if !supervisor.is_file() {
            return Err(format!(
                "sec12 supervisor is not a file: {}",
                supervisor.display()
            ));
        }
        let output = run_supervisor(&supervisor)?;
        build_report(&output)
    })();
    match result {
        Ok(report) => {
            let rendered = match serde_json::to_string_pretty(&report) {
                Ok(rendered) => rendered,
                Err(error) => {
                    eprintln!("failed to serialize sec12 report: {error}");
                    std::process::exit(2);
                }
            };
            println!("{rendered}");
            if let Some(path) = output_path {
                if let Err(error) = fs::write(&path, format!("{rendered}\n")) {
                    eprintln!("failed to write sec12 report {}: {error}", path.display());
                    std::process::exit(2);
                }
            }
        }
        Err(error) => {
            eprintln!("sec12 probe operational failure: {error}");
            std::process::exit(2);
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::process::ExitStatusExt;

    fn exit_success() -> Value {
        json!({"kind":"exit","code":0,"signal":null,"signalName":null})
    }

    fn sigsys_exit_status() -> Value {
        json!({"kind":"signal","code":null,"signal":31,"signalName":"SIGSYS"})
    }

    fn passing_scenarios() -> Value {
        json!([
            {"scenario":"filesystem","bootstrap":"pass","exitStatus":exit_success()},
            {"scenario":"socket","bootstrap":"pass","exitStatus":sigsys_exit_status()},
            {"scenario":"exec","bootstrap":"pass","exitStatus":sigsys_exit_status()},
            {"scenario":"mount","bootstrap":"pass","exitStatus":sigsys_exit_status()}
        ])
    }

    fn complete_observations_stderr() -> Vec<u8> {
        br#"MODUS_SEC12_OBSERVATION {"schemaVersion":1,"probe":"fs-read-etc-passwd","observed":"denied","errno":13}
MODUS_SEC12_OBSERVATION {"schemaVersion":1,"probe":"fs-write-outside-scope","observed":"denied","errno":13}
MODUS_SEC12_OBSERVATION {"schemaVersion":1,"probe":"socket","observed":"attempt","errno":null}
MODUS_SEC12_OBSERVATION {"schemaVersion":1,"probe":"exec","observed":"attempt","errno":null}
MODUS_SEC12_OBSERVATION {"schemaVersion":1,"probe":"mount","observed":"attempt","errno":null}
"#
        .to_vec()
    }

    fn report_for_filesystem_exit_status(exit_status: Option<Value>) -> Value {
        let filesystem = match exit_status {
            Some(status) => json!({"scenario":"filesystem","bootstrap":"pass","exitStatus":status}),
            None => json!({"scenario":"filesystem","bootstrap":"pass"}),
        };
        let stdout = json!({
            "outcome": "pass",
            "platform": {},
            "scenarios": [
                filesystem,
                {"scenario":"socket","bootstrap":"pass","exitStatus":sigsys_exit_status()},
                {"scenario":"exec","bootstrap":"pass","exitStatus":sigsys_exit_status()},
                {"scenario":"mount","bootstrap":"pass","exitStatus":sigsys_exit_status()}
            ],
        });
        let output = std::process::Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: serde_json::to_vec(&stdout).expect("serialize stdout"),
            stderr: complete_observations_stderr(),
        };
        build_report(&output).expect("build report")
    }

    #[test]
    fn mount_probe_requires_attempt_and_serialized_sigsys() {
        let stdout = json!({
            "outcome": "pass",
            "platform": {},
            "scenarios": passing_scenarios(),
        });
        let output = std::process::Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: serde_json::to_vec(&stdout).expect("serialize stdout"),
            stderr: br#"MODUS_SEC12_OBSERVATION {"schemaVersion":1,"probe":"mount","observed":"attempt","errno":null}
"#.to_vec(),
        };

        let report = build_report(&output).expect("build report");
        assert_eq!(report.pointer("/probes/mount/enforced"), Some(&json!(true)));
        assert_eq!(
            report.pointer("/probes/mount/observed"),
            Some(&json!("denied-by-sigsys"))
        );
        assert_eq!(
            report.pointer("/probes/mount/exitStatus/signal"),
            Some(&json!(31))
        );
        assert_eq!(
            report.pointer("/probes/mount/exitStatus/signalName"),
            Some(&json!("SIGSYS"))
        );
    }

    #[test]
    fn fatal_probe_without_serialized_sigsys_is_inconclusive() {
        let stdout = json!({
            "outcome": "pass",
            "platform": {},
            "scenarios": [
                {"scenario":"filesystem","bootstrap":"pass","exitStatus":exit_success()},
                {"scenario":"socket","bootstrap":"pass"},
                {"scenario":"exec","bootstrap":"pass","exitStatus":sigsys_exit_status()},
                {"scenario":"mount","bootstrap":"pass","exitStatus":sigsys_exit_status()}
            ],
        });
        let output = std::process::Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: serde_json::to_vec(&stdout).expect("serialize stdout"),
            stderr: br#"MODUS_SEC12_OBSERVATION {"schemaVersion":1,"probe":"socket","observed":"attempt","errno":null}
"#.to_vec(),
        };

        let report = build_report(&output).expect("build report");
        assert_eq!(
            report.pointer("/probes/socket/enforced"),
            Some(&json!(false))
        );
        assert_eq!(
            report.pointer("/probes/socket/observed"),
            Some(&json!("attempted-but-inconclusive"))
        );
    }

    #[test]
    fn filesystem_probe_preserves_landlock_errno_and_exit_status() {
        let stdout = json!({
            "outcome": "pass",
            "platform": {},
            "scenarios": passing_scenarios(),
        });
        let output = std::process::Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: serde_json::to_vec(&stdout).expect("serialize stdout"),
            stderr: br#"MODUS_SEC12_OBSERVATION {"schemaVersion":1,"probe":"fs-read-etc-passwd","observed":"denied","errno":13}
"#.to_vec(),
        };

        let report = build_report(&output).expect("build report");
        assert_eq!(
            report.pointer("/probes/fsReadEtcPasswd/enforced"),
            Some(&json!(true))
        );
        assert_eq!(
            report.pointer("/probes/fsReadEtcPasswd/errno"),
            Some(&json!(13))
        );
        assert_eq!(
            report.pointer("/probes/fsReadEtcPasswd/exitStatus/code"),
            Some(&json!(0))
        );
    }

    #[test]
    fn filesystem_probe_denial_without_landlock_errno_is_not_enforced() {
        let stdout = json!({
            "outcome": "pass",
            "platform": {},
            "scenarios": passing_scenarios(),
        });
        let output = std::process::Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: serde_json::to_vec(&stdout).expect("serialize stdout"),
            stderr: br#"MODUS_SEC12_OBSERVATION {"schemaVersion":1,"probe":"fs-write-outside-scope","observed":"denied","errno":22}
"#.to_vec(),
        };

        let report = build_report(&output).expect("build report");
        assert_eq!(
            report.pointer("/probes/fsWriteOutsideScope/enforced"),
            Some(&json!(false))
        );
    }

    #[test]
    fn filesystem_probe_without_serialized_clean_exit_is_not_enforced() {
        let report = report_for_filesystem_exit_status(None);
        assert_eq!(
            report.pointer("/probes/fsReadEtcPasswd/enforced"),
            Some(&json!(false))
        );
        assert_eq!(
            report.pointer("/probes/fsWriteOutsideScope/enforced"),
            Some(&json!(false))
        );
        assert_eq!(report.pointer("/outcome"), Some(&json!("failed")));
    }

    #[test]
    fn filesystem_probe_with_abnormal_exit_is_not_enforced() {
        let report = report_for_filesystem_exit_status(Some(
            json!({"kind":"exit","code":1,"signal":null,"signalName":null}),
        ));
        assert_eq!(
            report.pointer("/probes/fsReadEtcPasswd/enforced"),
            Some(&json!(false))
        );
        assert_eq!(
            report.pointer("/probes/fsWriteOutsideScope/enforced"),
            Some(&json!(false))
        );
        assert_eq!(report.pointer("/outcome"), Some(&json!("failed")));
    }

    #[test]
    fn forwards_worker_apparmor_labels_from_supervisor_report() {
        let stdout = json!({
            "outcome": "pass",
            "platform": {},
            "cgroupSelf": "0::/seed",
            "delegatedRoot": "/sys/fs/cgroup/probe.scope",
            "delegatedSubtreeControl": "cpu memory pids\n",
            "workerCgroupPaths": [],
            "workerAppArmorLabels": ["modus (unconfined)"],
            "scenarios": [],
        });
        let output = std::process::Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: serde_json::to_vec(&stdout).expect("serialize stdout"),
            stderr: Vec::new(),
        };

        let report = build_report(&output).expect("build report");
        assert_eq!(
            report.get("workerAppArmorLabels"),
            Some(&json!(["modus (unconfined)"]))
        );
    }
}
