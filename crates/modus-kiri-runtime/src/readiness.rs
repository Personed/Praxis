//! REV-004 post-install readiness probes.
//!
//! These probes are intentionally fail-closed. They exercise the real Kiri CLI
//! and container primitives; browser/media readiness is not inferred from file
//! transport or binary presence and remains blocked until the REV-003 evidence
//! profile supplies a homologated image/probe.

use crate::adapters::{CommandExecutor, CommandOutcome};
use crate::evidence::selected_rev003_evidence_image;
use crate::{KiriRuntimeStore, ReadinessVerification, RuntimeManagerError, RuntimeOperation};
use serde_json::{Map, Value};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

pub const REVIEW_PROBE_IMAGE: &str =
    "alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f";
const PROBE_IMAGE_DIGEST: &str =
    "sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f";

fn error(code: &'static str, message: impl Into<String>) -> RuntimeManagerError {
    RuntimeManagerError {
        code,
        message: message.into(),
    }
}

fn platform_os(operation: &RuntimeOperation) -> &str {
    operation
        .platform
        .split(['-', '_'])
        .next()
        .unwrap_or(operation.platform.as_str())
}

fn kiri_program(operation: &RuntimeOperation) -> PathBuf {
    match platform_os(operation) {
        "windows" => std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|root| root.join("Kiri").join("bin").join("kiri.exe"))
            .unwrap_or_else(|| PathBuf::from("kiri.exe")),
        "macos" | "darwin" => PathBuf::from("/Applications/Kiri.app/Contents/MacOS/kiri"),
        _ => PathBuf::from("kiri"),
    }
}

fn privileged(
    operation: &RuntimeOperation,
    program: &str,
    args: &[String],
) -> (PathBuf, Vec<String>) {
    if platform_os(operation) != "linux" {
        return (PathBuf::from(program), args.to_vec());
    }
    #[cfg(unix)]
    unsafe {
        if libc::geteuid() == 0 {
            return (PathBuf::from(program), args.to_vec());
        }
    }
    let mut sudo_args = vec!["-n".to_string(), program.to_string()];
    sudo_args.extend(args.iter().cloned());
    (PathBuf::from("sudo"), sudo_args)
}

fn execute_mutation(
    store: &KiriRuntimeStore,
    operation_id: &str,
    stage: &str,
    kind: &str,
    program: PathBuf,
    args: Vec<String>,
    timeout: Duration,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<CommandOutcome, RuntimeManagerError> {
    let intent = store.begin_mutation(operation_id, stage, kind)?;
    let outcome = executor.execute(&program, &args, timeout, cancellation);
    match outcome {
        Ok(result) if result.cancelled => {
            store.mark_mutation_uncertain(&intent.intent_id)?;
            Err(error(
                "PRX_ENV_CANCELLED",
                format!(
                    "{kind} cancellation interrupted an in-flight mutation; reconcile observed state before retrying"
                ),
            ))
        }
        Ok(result) if result.timed_out && result.kill_uncertain => {
            store.mark_mutation_uncertain(&intent.intent_id)?;
            Err(error(
                "PRX_ENV_INSTALL_TIMEOUT",
                format!("{kind} timed out and process termination could not be confirmed"),
            ))
        }
        Ok(result) if result.timed_out => {
            store.complete_mutation(&intent.intent_id)?;
            Err(error(
                "PRX_ENV_INSTALL_TIMEOUT",
                format!("{kind} exceeded the confirmed process timeout"),
            ))
        }
        Ok(result) if result.exit_code != Some(0) => {
            store.complete_mutation(&intent.intent_id)?;
            Err(error(
                if stage == "prepare_images" {
                    "PRX_ENV_IMAGE_UNAVAILABLE"
                } else {
                    "PRX_ENV_PERMISSION_REQUIRED"
                },
                format!(
                    "{kind} failed with exit {:?}: {}",
                    result.exit_code, result.stderr
                ),
            ))
        }
        Ok(result) => {
            store.complete_mutation(&intent.intent_id)?;
            Ok(result)
        }
        Err(spawn_error) => {
            store.complete_mutation(&intent.intent_id)?;
            Err(error(
                "PRX_ENV_ENGINE_UNREACHABLE",
                format!("could not execute {kind}: {spawn_error}"),
            ))
        }
    }
}

fn execute_probe(
    program: PathBuf,
    args: Vec<String>,
    timeout: Duration,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<CommandOutcome, RuntimeManagerError> {
    executor
        .execute(&program, &args, timeout, cancellation)
        .map_err(|spawn_error| {
            error(
                "PRX_ENV_ENGINE_UNREACHABLE",
                format!("probe could not execute: {spawn_error}"),
            )
        })
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

fn endpoint_probe(
    operation: &RuntimeOperation,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<bool, RuntimeManagerError> {
    let output = execute_probe(
        kiri_program(operation),
        strings(&["info", "--format", "{{.OSType}}"]),
        Duration::from_secs(30),
        executor,
        cancellation,
    )?;
    Ok(output.exit_code == Some(0) && output.stdout.trim() == "linux")
}

fn cleanup_probe_resources(
    store: &KiriRuntimeStore,
    operation: &RuntimeOperation,
    name: &str,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) {
    let cli = kiri_program(operation);
    for args in [
        vec!["rm", "-f", name],
        vec!["volume", "rm", name],
        vec!["network", "rm", name],
    ] {
        let kind = format!("cleanup_{}", args[0]);
        let _ = execute_mutation(
            store,
            &operation.operation_id,
            "verify_capabilities",
            &kind,
            cli.clone(),
            strings(&args),
            Duration::from_secs(30),
            executor,
            cancellation,
        );
    }
}

/// Runs configure_os_engine → start → prepare_images → verify_capabilities.
/// Browser/media are fail-closed in the runtime-only pinned alpine profile;
/// they are not treated as observed probes. Returning an explicit capability
/// failure is intentional and avoids a theatrical READY before REV-003 supplies
/// the evidence image/profile and executable probes.
pub fn prepare_engine_and_verify(
    store: &KiriRuntimeStore,
    operation: &RuntimeOperation,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<ReadinessVerification, RuntimeManagerError> {
    if operation.stage != "configure_os_engine" {
        return Err(RuntimeManagerError::conflict(format!(
            "readiness requires configure_os_engine checkpoint, observed {}",
            operation.stage
        )));
    }
    let os = platform_os(operation);
    if os == "linux" {
        let user = std::env::var("USER").unwrap_or_else(|_| "root".to_string());
        let (program, args) = privileged(operation, "kiri", &strings(&["host-access", &user]));
        execute_mutation(
            store,
            &operation.operation_id,
            "configure_os_engine",
            "kiri_host_access",
            program,
            args,
            Duration::from_secs(60),
            executor,
            cancellation,
        )?;
    }
    let operation = store.advance_stage(&operation.operation_id, "configure_os_engine", "start")?;

    if os == "linux" {
        let active = execute_probe(
            PathBuf::from("systemctl"),
            strings(&["is-active", "kiri.service"]),
            Duration::from_secs(10),
            executor,
            cancellation,
        )?;
        if !(active.exit_code == Some(0) && active.stdout.trim() == "active") {
            let (program, args) = privileged(
                &operation,
                "systemctl",
                &strings(&["start", "kiri.service"]),
            );
            execute_mutation(
                store,
                &operation.operation_id,
                "start",
                "start_kiri_service",
                program,
                args,
                Duration::from_secs(120),
                executor,
                cancellation,
            )?;
        }
    } else {
        execute_mutation(
            store,
            &operation.operation_id,
            "start",
            "kiri_engine_start",
            kiri_program(&operation),
            strings(&["engine", "start"]),
            Duration::from_secs(180),
            executor,
            cancellation,
        )?;
    }
    let endpoint = endpoint_probe(&operation, executor, cancellation)?;
    if !endpoint {
        return Err(error(
            "PRX_ENV_ENGINE_UNREACHABLE",
            "kiri info did not report a linux engine endpoint",
        ));
    }
    let operation = store.advance_stage(&operation.operation_id, "start", "prepare_images")?;

    execute_mutation(
        store,
        &operation.operation_id,
        "prepare_images",
        "pull_review_probe_image",
        kiri_program(&operation),
        strings(&["pull", REVIEW_PROBE_IMAGE]),
        Duration::from_secs(240),
        executor,
        cancellation,
    )?;
    let inspect = execute_probe(
        kiri_program(&operation),
        strings(&[
            "image",
            "inspect",
            REVIEW_PROBE_IMAGE,
            "--format",
            "{{json .RepoDigests}}|{{.Id}}|{{.Architecture}}|{{.Os}}",
        ]),
        Duration::from_secs(30),
        executor,
        cancellation,
    )?;
    if inspect.exit_code != Some(0) || !inspect.stdout.contains(PROBE_IMAGE_DIGEST) {
        return Err(error(
            "PRX_ENV_IMAGE_UNAVAILABLE",
            "pulled probe image did not expose the pinned digest",
        ));
    }
    let evidence_image = selected_rev003_evidence_image()?;
    execute_mutation(
        store,
        &operation.operation_id,
        "prepare_images",
        "pull_rev003_evidence_image",
        kiri_program(&operation),
        strings(&["pull", &evidence_image.reference]),
        Duration::from_secs(600),
        executor,
        cancellation,
    )?;
    let evidence_inspect = execute_probe(
        kiri_program(&operation),
        strings(&[
            "image",
            "inspect",
            &evidence_image.reference,
            "--format",
            "{{json .RepoDigests}}|{{.Id}}|{{.Architecture}}|{{.Os}}",
        ]),
        Duration::from_secs(30),
        executor,
        cancellation,
    )?;
    if evidence_inspect.exit_code != Some(0)
        || !evidence_inspect.stdout.contains(&evidence_image.digest)
    {
        return Err(error(
            "PRX_ENV_IMAGE_UNAVAILABLE",
            "pulled REV-003 evidence image did not expose the pinned digest",
        ));
    }
    let operation = store.advance_stage(
        &operation.operation_id,
        "prepare_images",
        "verify_capabilities",
    )?;

    let suffix = operation
        .operation_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .take(12)
        .collect::<String>()
        .to_lowercase();
    let name = format!("praxis-ready-{suffix}");
    let cli = kiri_program(&operation);
    let mut capabilities = Map::new();
    let mut failure: Option<String> = None;
    let mut run_probe = |capability: &str, args: Vec<String>, expect: Option<&str>| -> bool {
        let result = execute_probe(
            cli.clone(),
            args,
            Duration::from_secs(60),
            executor,
            cancellation,
        );
        let pass = match result {
            Ok(output) => {
                output.exit_code == Some(0)
                    && expect.is_none_or(|needle| output.stdout.contains(needle))
            }
            Err(_) => false,
        };
        capabilities.insert(capability.to_string(), Value::Bool(pass));
        if !pass && failure.is_none() {
            failure = Some(capability.to_string());
        }
        pass
    };

    let network = run_probe(
        "networkAttach",
        strings(&[
            "network",
            "create",
            "--label",
            "praxis.rev004=readiness",
            &name,
        ]),
        None,
    );
    let volume = network
        && run_probe(
            "volumeCreate",
            strings(&[
                "volume",
                "create",
                "--label",
                "praxis.rev004=readiness",
                &name,
            ]),
            None,
        );
    let container_created = volume
        && run_probe(
            "containerCreateObserved",
            strings(&[
                "container",
                "create",
                "--name",
                &name,
                "--label",
                "praxis.rev004=readiness",
                "--network",
                &name,
                "--mount",
                &format!("type=volume,source={name},target=/probe"),
                REVIEW_PROBE_IMAGE,
                "sleep",
                "30",
            ]),
            None,
        )
        && run_probe("containerStart", strings(&["start", &name]), None);
    let roundtrip = container_created
        && run_probe(
            "volumeFileRoundTrip",
            strings(&[
                "exec",
                &name,
                "sh",
                "-c",
                "printf rev004-ok >/probe/marker && cat /probe/marker",
            ]),
            Some("rev004-ok"),
        );
    let attached = roundtrip
        && run_probe(
            "networkAttachObserved",
            strings(&[
                "container",
                "inspect",
                "--format",
                "{{json .NetworkSettings.Networks}}",
                &name,
            ]),
            Some(&name),
        );

    capabilities.insert("networkAttach".into(), Value::Bool(network && attached));
    capabilities.insert(
        "containerCreateStartExec".into(),
        Value::Bool(container_created),
    );
    capabilities.insert("volumeFileRoundTrip".into(), Value::Bool(roundtrip));
    capabilities.insert("browserCapture".into(), Value::Bool(false));
    capabilities.insert("mediaExport".into(), Value::Bool(false));
    cleanup_probe_resources(store, &operation, &name, executor, cancellation);

    let readiness = ReadinessVerification {
        schema_version: 1,
        binary_present: true,
        endpoint_responding: endpoint,
        capabilities,
        artifact_digest: operation.artifact_digest.clone(),
        image_digest: evidence_image.digest.clone(),
        capability_probes_observed: false,
    };
    if !container_created || !roundtrip || !network || !volume || !attached {
        return Err(error(
            "PRX_ENV_CAPABILITY_FAILED",
            format!(
                "container readiness probe failed at {}",
                failure.unwrap_or_else(|| "unknown capability".into())
            ),
        ));
    }
    let all_required = [
        "containerCreateStartExec",
        "volumeFileRoundTrip",
        "networkAttach",
        "browserCapture",
        "mediaExport",
    ]
    .iter()
    .all(|capability| {
        readiness
            .capabilities
            .get(*capability)
            .and_then(Value::as_bool)
            == Some(true)
    });
    if all_required {
        store.mark_ready(&operation.operation_id, &readiness)?;
        return Ok(readiness);
    }
    Err(error(
        "PRX_ENV_CAPABILITY_FAILED",
        "browserCapture/mediaExport require the REV-003 evidence image/profile; runtime-only alpine probes cannot claim them",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::EnsureReadyRequest;
    use std::path::Path;
    use std::sync::Mutex;

    struct ProbeExecutor {
        endpoint: bool,
        commands: Mutex<Vec<String>>,
    }

    impl CommandExecutor for ProbeExecutor {
        fn execute(
            &self,
            _program: &Path,
            args: &[String],
            _timeout: Duration,
            _cancellation: Option<&AtomicBool>,
        ) -> Result<CommandOutcome, String> {
            let joined = args.join(" ");
            self.commands.lock().unwrap().push(joined.clone());
            let stdout = if joined == "info --format {{.OSType}}" && self.endpoint {
                "linux".to_string()
            } else if joined.contains("image inspect") {
                if joined.contains("praxis-rev003-evidence") {
                    let selected = selected_rev003_evidence_image().unwrap();
                    format!("{}|image-id|amd64|linux", selected.digest)
                } else {
                    format!("{}|image-id|amd64|linux", PROBE_IMAGE_DIGEST)
                }
            } else if joined.starts_with("exec ") {
                "rev004-ok".to_string()
            } else if joined.starts_with("container inspect") {
                format!(
                    "{{\"{}\":{{}}}}",
                    joined.rsplit(' ').next().unwrap_or("probe")
                )
            } else if joined == "is-active kiri.service" {
                "active".to_string()
            } else {
                String::new()
            };
            Ok(CommandOutcome {
                exit_code: Some(0),
                stdout,
                stderr: String::new(),
                timed_out: false,
                cancelled: false,
                kill_uncertain: false,
            })
        }
    }

    fn operation_at_configure(store: &KiriRuntimeStore) -> RuntimeOperation {
        let operation = store
            .ensure_ready(&EnsureReadyRequest {
                request_id: "request".into(),
                consumer_id: "consumer".into(),
                installation_id: "installation".into(),
                compatible_profile_key: "linux-x64/reviewer-profile-v1".into(),
                platform: "linux-x64".into(),
                artifact_version: "0.3.0".into(),
                artifact_digest: "a".repeat(64),
                manifest_selected: "matrix#linux-x64".into(),
                ownership: "managed".into(),
            })
            .unwrap();
        for (from, to) in [
            ("detect", "preflight"),
            ("preflight", "download"),
            ("download", "verify"),
            ("verify", "install"),
            ("install", "configure_os_engine"),
        ] {
            store
                .advance_stage(&operation.operation_id, from, to)
                .unwrap();
        }
        store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap()
    }

    #[test]
    fn runtime_probes_are_explicit_but_browser_media_fail_closed() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation_at_configure(&store);
        let executor = ProbeExecutor {
            endpoint: true,
            commands: Mutex::new(Vec::new()),
        };
        let error = prepare_engine_and_verify(&store, &operation, &executor, None).unwrap_err();
        assert_eq!(error.code, "PRX_ENV_CAPABILITY_FAILED");
        assert!(error.message.contains("REV-003"));
        let current = store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap();
        assert_eq!(current.stage, "verify_capabilities");
        assert_eq!(current.state, "preparing");
        let commands = executor.commands.lock().unwrap().join("\n");
        assert!(commands.contains("host-access"));
        assert!(commands.contains("pull alpine@sha256:49340b"));
        assert!(commands.contains("container create"));
        assert!(commands.contains("printf rev004-ok"));
        let selected = selected_rev003_evidence_image().unwrap();
        assert!(commands.contains(&format!("pull {}", selected.reference)));
        assert!(commands.contains(&format!("image inspect {}", selected.reference)));
    }

    #[test]
    fn endpoint_response_alone_cannot_advance_past_start() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation_at_configure(&store);
        let executor = ProbeExecutor {
            endpoint: false,
            commands: Mutex::new(Vec::new()),
        };
        let error = prepare_engine_and_verify(&store, &operation, &executor, None).unwrap_err();
        assert_eq!(error.code, "PRX_ENV_ENGINE_UNREACHABLE");
        let commands = executor.commands.lock().unwrap().join("\n");
        assert!(!commands.contains("pull alpine@"));
    }
}
