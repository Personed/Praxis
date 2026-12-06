//! Executes the productive RuntimeManager preparation worker once and writes
//! the durable operation/event journal as JSON. This is an audit harness: it
//! does not relax readiness requirements or interpret the evidence itself.

use modus_kiri_runtime::preparation::KiriRuntimePreparationRunner;
use modus_kiri_runtime::{EnsureReadyRequest, KiriRuntimeStore};
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

fn arg_value(args: &[String], name: &str) -> Result<String, String> {
    args.windows(2)
        .find(|pair| pair[0] == name)
        .map(|pair| pair[1].clone())
        .ok_or_else(|| format!("missing required {name}"))
}

fn host_platform() -> String {
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    };
    format!("{}-{}", std::env::consts::OS, arch)
}

fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let state_dir = PathBuf::from(arg_value(&args, "--state-dir")?);
    std::fs::create_dir_all(&state_dir).map_err(|error| error.to_string())?;
    let state_dir = std::fs::canonicalize(state_dir).map_err(|error| error.to_string())?;
    let output = PathBuf::from(arg_value(&args, "--output")?);
    let run_id = arg_value(&args, "--run-id")?;
    let timeout_secs = arg_value(&args, "--timeout-secs")
        .unwrap_or_else(|_| "1800".into())
        .parse::<u64>()
        .map_err(|error| format!("invalid --timeout-secs: {error}"))?;
    let cache_dir = state_dir.join("cache");
    let evidence_dir = cache_dir.join("rev003-evidence");
    std::fs::create_dir_all(&evidence_dir).map_err(|error| error.to_string())?;

    let store = Arc::new(
        KiriRuntimeStore::open(state_dir.join("kiri-runtime.sqlite"))
            .map_err(|error| error.to_string())?,
    );
    let _ = store.mark_unresolved_mutations_uncertain();
    let runner = KiriRuntimePreparationRunner::production(Arc::clone(&store), cache_dir);
    let platform = host_platform();
    let request = EnsureReadyRequest {
        request_id: format!("runtime-manager-proof-{run_id}"),
        consumer_id: format!("runtime-manager-proof:{run_id}"),
        installation_id: "praxis-kiri-runtime".into(),
        compatible_profile_key: format!("{platform}/reviewer-profile-v1"),
        platform,
        artifact_version: String::new(),
        artifact_digest: String::new(),
        manifest_selected: String::new(),
        ownership: "managed".into(),
    };
    let admitted = store
        .ensure_ready(&request)
        .map_err(|error| error.to_string())?;
    runner.spawn_preparation(&admitted);

    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    let mut operation = admitted;
    while operation.state == "preparing" && Instant::now() < deadline {
        std::thread::sleep(Duration::from_secs(1));
        operation = store
            .get_operation(&operation.operation_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "RuntimeManager lost the admitted operation".to_string())?;
    }
    let events = store
        .read_events(&operation.operation_id, 0)
        .map_err(|error| error.to_string())?;
    let unresolved = store
        .unresolved_mutation_intents(&operation.operation_id)
        .map_err(|error| error.to_string())?;
    let diagnostics_dir = output
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join("diagnostics");
    let diagnostics_path = store
        .export_diagnostics(&operation.operation_id, &diagnostics_dir)
        .ok();
    let report = json!({
        "schemaVersion": 1,
        "kind": "kiri-runtime-manager-productive-proof",
        "runId": run_id,
        "operation": operation,
        "events": events,
        "diagnosticsPath": diagnostics_path,
        "unresolvedMutationCount": unresolved.len(),
        "uncertainMutationCount": unresolved.iter().filter(|intent| intent.uncertain).count(),
        "evidenceRoot": evidence_dir,
        "scope": "one real RuntimeManager preparation worker execution on the current host; not multiplatform evidence or homologation"
    });
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    std::fs::write(&output, serde_json::to_vec_pretty(&report).unwrap())
        .map_err(|error| error.to_string())?;
    if operation.state == "ready" && unresolved.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "RuntimeManager did not reach a clean ready state (state {}, stage {}, unresolved {})",
            operation.state,
            operation.stage,
            unresolved.len()
        ))
    }
}
