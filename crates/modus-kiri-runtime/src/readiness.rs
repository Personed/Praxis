//! REV-004 post-install readiness probes.
//!
//! These probes are intentionally fail-closed. They exercise the real Kiri CLI,
//! container primitives and the pinned REV-003 browser/media evidence runner;
//! readiness is never inferred from file transport, image presence or endpoint
//! response alone.

use crate::adapters::{CommandExecutor, CommandOutcome};
use crate::evidence::selected_rev003_evidence_image;
use crate::{KiriRuntimeStore, ReadinessVerification, RuntimeManagerError, RuntimeOperation};
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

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
                } else if stage == "verify_capabilities" {
                    "PRX_ENV_CAPABILITY_FAILED"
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

pub(crate) fn readiness_probe_base_name(operation: &RuntimeOperation) -> String {
    let suffix = operation
        .operation_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .take(12)
        .collect::<String>()
        .to_lowercase();
    format!("praxis-ready-{suffix}")
}

pub(crate) fn rev003_evidence_resource_name(operation: &RuntimeOperation) -> String {
    format!("{}-evidence", readiness_probe_base_name(operation))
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

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}

fn container_exit_code(stdout: &str) -> Option<i32> {
    let (running, code) = stdout.trim().split_once('|')?;
    if running != "false" {
        return None;
    }
    code.trim().parse().ok()
}

fn remove_stale_evidence_container_if_exited(
    store: &KiriRuntimeStore,
    operation: &RuntimeOperation,
    name: &str,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<(), RuntimeManagerError> {
    let cli = kiri_program(operation);
    let inspect = execute_probe(
        cli,
        strings(&[
            "container",
            "inspect",
            "--format",
            "{{.State.Running}}|{{.State.ExitCode}}",
            name,
        ]),
        Duration::from_secs(15),
        executor,
        cancellation,
    )
    .map_err(|spawn_error| {
        error(
            "PRX_ENV_ENGINE_UNREACHABLE",
            format!("could not inspect stale REV-003 evidence container: {spawn_error}"),
        )
    })?;
    if inspect.exit_code != Some(0) {
        // Do not infer engine state from a missing-container message whose exact
        // wording is CLI-dependent. Creation remains the observable authority:
        // a real leftover/conflict or engine failure fails closed there.
        return Ok(());
    }
    if inspect.stdout.trim().starts_with("true|") {
        return Err(RuntimeManagerError::conflict(
            "a REV-003 evidence container with this operation name is still running; refusing silent removal",
        ));
    }
    if container_exit_code(&inspect.stdout).is_none() {
        return Err(error(
            "PRX_ENV_ENGINE_UNREACHABLE",
            "REV-003 evidence container state was malformed or unobservable",
        ));
    }
    execute_mutation(
        store,
        &operation.operation_id,
        "verify_capabilities",
        "remove_stale_rev003_evidence_container",
        kiri_program(operation),
        strings(&["rm", "-f", name]),
        Duration::from_secs(30),
        executor,
        cancellation,
    )?;
    Ok(())
}

fn cleanup_evidence_container(
    store: &KiriRuntimeStore,
    operation: &RuntimeOperation,
    name: &str,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) {
    let _ = execute_mutation(
        store,
        &operation.operation_id,
        "verify_capabilities",
        "cleanup_rev003_evidence_container",
        kiri_program(operation),
        strings(&["rm", "-f", name]),
        Duration::from_secs(30),
        executor,
        cancellation,
    );
}

fn rev003_run_identity(operation: &RuntimeOperation) -> (String, String) {
    let run_id = format!(
        "runtime-readiness-{}",
        operation
            .operation_id
            .chars()
            .filter(|character| character.is_ascii_alphanumeric())
            .take(16)
            .collect::<String>()
            .to_lowercase()
    );
    (
        run_id,
        format!("attempt-{}", operation.event_sequence.max(1)),
    )
}

#[derive(Debug)]
struct Rev003ProofOutcome {
    passed: bool,
    export_dir: Option<PathBuf>,
}

fn export_rev003_evidence(
    store: &KiriRuntimeStore,
    operation: &RuntimeOperation,
    resource_name: &str,
    export_root: &Path,
    run_id: &str,
    attempt_id: &str,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<PathBuf, RuntimeManagerError> {
    let export_dir = export_root.join(format!("{run_id}-{attempt_id}"));
    std::fs::create_dir_all(&export_dir).map_err(|io_error| {
        error(
            "PRX_ENV_CAPABILITY_FAILED",
            format!("could not create REV-003 host evidence directory: {io_error}"),
        )
    })?;
    execute_mutation(
        store,
        &operation.operation_id,
        "verify_capabilities",
        "export_rev003_evidence_before_removal",
        kiri_program(operation),
        strings(&[
            "cp",
            &format!("{resource_name}:/evidence/."),
            &export_dir.to_string_lossy(),
        ]),
        Duration::from_secs(120),
        executor,
        cancellation,
    )?;
    if !export_dir.join("manifest.json").is_file() {
        return Err(error(
            "PRX_ENV_CAPABILITY_FAILED",
            "exported REV-003 evidence does not contain manifest.json on the host",
        ));
    }
    Ok(export_dir)
}

/// Executes the REV-003 runner in the pinned evidence container and validates
/// the exported package before the container is removed. The long-running
/// mutation intent remains open while the container is polled; interruption or
/// loss of observability is uncertainty, never silent success or replay.
fn execute_rev003_browser_media_proof(
    store: &KiriRuntimeStore,
    operation: &RuntimeOperation,
    evidence_image: &crate::evidence::EvidenceImageSelection,
    base_name: &str,
    export_root: &Path,
    executor: &dyn CommandExecutor,
    cancellation: Option<&AtomicBool>,
) -> Result<Rev003ProofOutcome, RuntimeManagerError> {
    let resource_name = format!("{base_name}-evidence");
    let cli = kiri_program(operation);
    execute_mutation(
        store,
        &operation.operation_id,
        "verify_capabilities",
        "create_rev003_evidence_volume",
        cli.clone(),
        strings(&[
            "volume",
            "create",
            "--label",
            "praxis.rev003=browser-media-proof",
            "--label",
            &format!("praxis.rev003.operation={}", operation.operation_id),
            &resource_name,
        ]),
        Duration::from_secs(30),
        executor,
        cancellation,
    )?;

    remove_stale_evidence_container_if_exited(
        store,
        operation,
        &resource_name,
        executor,
        cancellation,
    )?;

    let (run_id, attempt_id) = rev003_run_identity(operation);
    let quoted = [
        shell_quote(&run_id),
        shell_quote(&attempt_id),
        shell_quote(&evidence_image.digest),
        shell_quote(&operation.artifact_version),
    ];
    let runner_command = format!(
        "node /opt/persona/rev003-runner.mjs --output /evidence --run-id {} --attempt-id {} --image-digest {} --kiri-version {} --network-policy none && node /opt/persona/validate-rev003-evidence.mjs /evidence/manifest.json --root /evidence",
        quoted[0], quoted[1], quoted[2], quoted[3]
    );
    execute_mutation(
        store,
        &operation.operation_id,
        "verify_capabilities",
        "create_rev003_evidence_container",
        cli.clone(),
        strings(&[
            "container",
            "create",
            "--name",
            &resource_name,
            "--label",
            "praxis.rev003=browser-media-proof",
            "--label",
            &format!("praxis.rev003.operation={}", operation.operation_id),
            "--network",
            "none",
            "--read-only",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges:true",
            "--user",
            "1000:1000",
            "--tmpfs",
            "/tmp:rw,nosuid,nodev,size=128m,mode=1777",
            "--mount",
            &format!("type=volume,source={resource_name},target=/evidence"),
            &evidence_image.reference,
            "sh",
            "-eu",
            "-c",
            &runner_command,
        ]),
        Duration::from_secs(60),
        executor,
        cancellation,
    )?;

    let intent = store.begin_mutation(
        &operation.operation_id,
        "verify_capabilities",
        "run_rev003_browser_media_proof",
    )?;
    let start = executor.execute(
        &cli,
        &strings(&["start", &resource_name]),
        Duration::from_secs(30),
        cancellation,
    );
    match start {
        Ok(result) if result.cancelled || result.timed_out => {
            store.mark_mutation_uncertain(&intent.intent_id)?;
            cleanup_evidence_container(store, operation, &resource_name, executor, cancellation);
            return Err(error(
                "PRX_ENV_CANCELLED",
                "REV-003 proof start was interrupted before container exit could be observed",
            ));
        }
        Ok(result) if result.exit_code != Some(0) => {
            store.complete_mutation(&intent.intent_id)?;
            cleanup_evidence_container(store, operation, &resource_name, executor, cancellation);
            return Err(error(
                "PRX_ENV_CAPABILITY_FAILED",
                format!(
                    "REV-003 evidence container did not start: {}",
                    result.stderr
                ),
            ));
        }
        Ok(_) => {}
        Err(spawn_error) => {
            store.complete_mutation(&intent.intent_id)?;
            cleanup_evidence_container(store, operation, &resource_name, executor, cancellation);
            return Err(error(
                "PRX_ENV_ENGINE_UNREACHABLE",
                format!("could not start REV-003 evidence container: {spawn_error}"),
            ));
        }
    }

    let deadline = Instant::now() + Duration::from_secs(600);
    loop {
        if cancellation.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            store.mark_mutation_uncertain(&intent.intent_id)?;
            return Err(error(
                "PRX_ENV_CANCELLED",
                "REV-003 proof cancellation left the in-flight container outcome unobserved",
            ));
        }
        if Instant::now() >= deadline {
            store.mark_mutation_uncertain(&intent.intent_id)?;
            return Err(error(
                "PRX_ENV_INSTALL_TIMEOUT",
                "REV-003 proof did not reach an observed container exit before the deadline",
            ));
        }
        let inspect = execute_probe(
            cli.clone(),
            strings(&[
                "container",
                "inspect",
                "--format",
                "{{.State.Running}}|{{.State.ExitCode}}",
                &resource_name,
            ]),
            Duration::from_secs(15),
            executor,
            cancellation,
        );
        let inspect = match inspect {
            Ok(output) if output.exit_code == Some(0) => output,
            _ => {
                store.mark_mutation_uncertain(&intent.intent_id)?;
                return Err(error(
                    "PRX_ENV_ENGINE_UNREACHABLE",
                    "lost observability of the in-flight REV-003 evidence container",
                ));
            }
        };
        if let Some(exit_code) = container_exit_code(&inspect.stdout) {
            store.complete_mutation(&intent.intent_id)?;
            let outcome = export_rev003_evidence(
                store,
                operation,
                &resource_name,
                export_root,
                &run_id,
                &attempt_id,
                executor,
                cancellation,
            )
            .map(|export_dir| Rev003ProofOutcome {
                passed: exit_code == 0,
                export_dir: Some(export_dir),
            });
            cleanup_evidence_container(store, operation, &resource_name, executor, cancellation);
            return outcome;
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

/// Runs configure_os_engine → start → prepare_images → verify_capabilities.
/// Browser/media readiness requires the pinned REV-003 runner to produce a
/// validated evidence package in a real Kiri container. Any failed or uncertain
/// probe is an explicit capability failure, never a theatrical READY.
pub fn prepare_engine_and_verify(
    store: &KiriRuntimeStore,
    operation: &RuntimeOperation,
    evidence_export_root: &Path,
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

    let name = readiness_probe_base_name(&operation);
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
    let browser_media_result = if container_created && roundtrip && network && volume && attached {
        Some(execute_rev003_browser_media_proof(
            store,
            &operation,
            &evidence_image,
            &name,
            evidence_export_root,
            executor,
            cancellation,
        ))
    } else {
        None
    };
    cleanup_probe_resources(store, &operation, &name, executor, cancellation);
    let (browser_media, browser_media_observed, browser_media_error, export_dir) =
        match browser_media_result {
            Some(Ok(outcome)) => (outcome.passed, true, None, outcome.export_dir),
            Some(Err(proof_error)) => (false, false, Some(proof_error), None),
            None => (false, false, None, None),
        };
    capabilities.insert("browserCapture".into(), Value::Bool(browser_media));
    capabilities.insert("mediaExport".into(), Value::Bool(browser_media));

    let readiness = ReadinessVerification {
        schema_version: 1,
        binary_present: true,
        endpoint_responding: endpoint,
        capabilities,
        artifact_digest: operation.artifact_digest.clone(),
        image_digest: evidence_image.digest.clone(),
        capability_probes_observed: browser_media_observed,
        evidence_refs: {
            let (run_id, attempt_id) = rev003_run_identity(&operation);
            let mut refs = vec![
                format!("kiri-volume:{name}-evidence"),
                format!("rev003-run:{run_id}/{attempt_id}"),
            ];
            if let Some(export_dir) = export_dir {
                refs.push(format!("host-export:{}", export_dir.display()));
            }
            refs
        },
    };
    if let Some(proof_error) = browser_media_error {
        return Err(proof_error);
    }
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
        "REV-003 browser/media proof did not produce a validated evidence package in the pinned Kiri evidence container",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::EnsureReadyRequest;
    use std::path::Path;
    use std::sync::{Arc, Mutex};

    struct ProbeExecutor {
        endpoint: bool,
        evidence_exit_code: i32,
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
            if args.first().is_some_and(|arg| arg == "cp") {
                if let Some(destination) = args.last() {
                    let destination = Path::new(destination);
                    std::fs::create_dir_all(destination).map_err(|error| error.to_string())?;
                    std::fs::write(destination.join("manifest.json"), "{}")
                        .map_err(|error| error.to_string())?;
                }
            }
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
            } else if joined.contains("{{.State.Running}}|{{.State.ExitCode}}") {
                format!("false|{}", self.evidence_exit_code)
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

    struct CancellingAfterStartExecutor {
        inner: ProbeExecutor,
        cancellation: Arc<AtomicBool>,
    }

    impl CommandExecutor for CancellingAfterStartExecutor {
        fn execute(
            &self,
            program: &Path,
            args: &[String],
            timeout: Duration,
            cancellation: Option<&AtomicBool>,
        ) -> Result<CommandOutcome, String> {
            let outcome = self.inner.execute(program, args, timeout, cancellation);
            if args.len() == 2 && args[0] == "start" && args[1].ends_with("-evidence") {
                self.cancellation.store(true, Ordering::SeqCst);
            }
            outcome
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
    fn runtime_and_rev003_probes_can_reach_ready_only_after_validated_evidence() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation_at_configure(&store);
        let executor = ProbeExecutor {
            endpoint: true,
            evidence_exit_code: 0,
            commands: Mutex::new(Vec::new()),
        };
        let readiness = prepare_engine_and_verify(
            &store,
            &operation,
            &std::env::temp_dir().join(format!("rev003-test-{}", operation.operation_id)),
            &executor,
            None,
        )
        .unwrap();
        assert_eq!(
            readiness.capabilities.get("browserCapture"),
            Some(&Value::Bool(true))
        );
        assert_eq!(
            readiness.capabilities.get("mediaExport"),
            Some(&Value::Bool(true))
        );
        assert!(readiness.capability_probes_observed);
        assert!(
            readiness
                .evidence_refs
                .iter()
                .any(|reference| reference.starts_with("host-export:"))
        );
        let selected = selected_rev003_evidence_image().unwrap();
        assert_eq!(readiness.image_digest, selected.digest);
        let current = store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap();
        assert_eq!(current.stage, "verify_capabilities");
        assert_eq!(current.state, "ready");
        assert!(
            store
                .unresolved_mutation_intents(&operation.operation_id)
                .unwrap()
                .is_empty()
        );
        let commands = executor.commands.lock().unwrap().join("\n");
        assert!(commands.contains("host-access"));
        assert!(commands.contains("pull alpine@sha256:49340b"));
        assert!(commands.contains("printf rev004-ok"));
        assert!(commands.contains(&format!("pull {}", selected.reference)));
        assert!(commands.contains(&format!("image inspect {}", selected.reference)));
        assert!(commands.contains("rev003-runner.mjs"));
        assert!(commands.contains("validate-rev003-evidence.mjs"));
        assert!(commands.contains("cp "));
        assert!(commands.contains(":/evidence/."));
        assert!(commands.contains("--network none --read-only --cap-drop ALL"));
        assert!(commands.contains("{{.State.Running}}|{{.State.ExitCode}}"));
    }

    #[test]
    fn failed_rev003_runner_is_observed_capability_failure_not_ready() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation_at_configure(&store);
        let executor = ProbeExecutor {
            endpoint: true,
            evidence_exit_code: 1,
            commands: Mutex::new(Vec::new()),
        };
        let error = prepare_engine_and_verify(
            &store,
            &operation,
            &std::env::temp_dir().join(format!("rev003-test-{}", operation.operation_id)),
            &executor,
            None,
        )
        .unwrap_err();
        assert_eq!(error.code, "PRX_ENV_CAPABILITY_FAILED");
        assert!(error.message.contains("validated evidence package"));
        let current = store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap();
        assert_eq!(current.state, "preparing");
        assert!(
            store
                .unresolved_mutation_intents(&operation.operation_id)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn cancelling_during_rev003_proof_marks_in_flight_mutation_uncertain() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation_at_configure(&store);
        let cancellation = Arc::new(AtomicBool::new(false));
        let executor = CancellingAfterStartExecutor {
            inner: ProbeExecutor {
                endpoint: true,
                evidence_exit_code: 0,
                commands: Mutex::new(Vec::new()),
            },
            cancellation: cancellation.clone(),
        };
        let error = prepare_engine_and_verify(
            &store,
            &operation,
            &std::env::temp_dir().join(format!("rev003-test-{}", operation.operation_id)),
            &executor,
            Some(cancellation.as_ref()),
        )
        .unwrap_err();
        assert_eq!(error.code, "PRX_ENV_CANCELLED");
        let unresolved = store
            .unresolved_mutation_intents(&operation.operation_id)
            .unwrap();
        assert!(unresolved.iter().any(|intent| {
            intent.mutation_kind == "run_rev003_browser_media_proof"
                && intent.uncertain
                && !intent.outcome_observed
                && !intent.automatic_replay_allowed
        }));
    }

    #[test]
    fn endpoint_response_alone_cannot_advance_past_start() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = operation_at_configure(&store);
        let executor = ProbeExecutor {
            endpoint: false,
            evidence_exit_code: 0,
            commands: Mutex::new(Vec::new()),
        };
        let error = prepare_engine_and_verify(
            &store,
            &operation,
            &std::env::temp_dir().join(format!("rev003-test-{}", operation.operation_id)),
            &executor,
            None,
        )
        .unwrap_err();
        assert_eq!(error.code, "PRX_ENV_ENGINE_UNREACHABLE");
        let commands = executor.commands.lock().unwrap().join("\n");
        assert!(!commands.contains("pull alpine@"));
    }
}
