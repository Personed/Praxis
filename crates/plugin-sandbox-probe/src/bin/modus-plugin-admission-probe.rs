//! Production admission probe (S2/F3): exercises the REAL production decision
//! surface — `ProductionAdmissionGate::from_install_config` with on-disk
//! install config files plus `execute_plugin_catalog` — across positive and
//! negative admission scenarios, recording exact rejection reasons so the
//! workflow gate can compare them against the per-platform expectation table.
//!
//! The probe never asserts pass/fail itself beyond structural sanity; the
//! workflow gate owns the exact-reason expectations. `new_for_test` is never
//! used: every scenario goes through file-backed config loading.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use modus_plugin_execution_protocol::plugin_catalog::{InMemoryPluginCatalog, PluginCatalogEntry};
use modus_plugin_execution_protocol::plugin_manifest::{
    FS_READ_CAPABILITY, PluginCapabilityDeclaration, PluginDeclaredLimits, PluginManifestPayload,
    TEST_VERIFYING_KEY_BYTES, sign_payload_with_key, verifying_key_bytes_for_signing_key,
};
use modus_plugin_execution_supervisor::production_admission::{
    PluginCatalogOutcome, ProductionAdmissionGate, execute_plugin_catalog,
};
use serde::Serialize;

const ARTIFACT: &[u8] = include_bytes!("../../fixtures/fs_read.wasm");
const VALID_PLUGIN: &str = "admission-probe-valid";
const ENTRYPOINT: &str = "read_inside";

#[derive(Serialize)]
struct ScenarioRecord {
    decision: String,
    reason: Option<String>,
    before_spawn: bool,
    worker_dirs_before: u64,
    worker_dirs_after: u64,
}

#[derive(Serialize)]
struct ProbeReport {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    #[serde(rename = "probeSet")]
    probe_set: String,
    mode: String,
    platform: String,
    arch: String,
    #[serde(rename = "gateConfigError")]
    gate_config_error: Option<String>,
    scenarios: serde_json::Map<String, serde_json::Value>,
    outcome: String,
}

fn worker_dir_count(cgroup_root: Option<&Path>) -> u64 {
    let Some(root) = cgroup_root else { return 0 };
    let Ok(entries) = fs::read_dir(root) else {
        return 0;
    };
    entries
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.starts_with("modus-worker-"))
        })
        .count() as u64
}

fn fresh_signing_key() -> [u8; 32] {
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).expect("OS entropy must be available for probe key generation");
    key
}

fn manifest_json(artifact: &[u8], signing_key: &[u8; 32], plugin_id: &str) -> String {
    let payload = PluginManifestPayload {
        artifact_sha256: hex::encode(sha256(artifact)),
        plugin_id: plugin_id.into(),
        version: "1.0.0".into(),
        capabilities_declaradas: vec![PluginCapabilityDeclaration {
            capability: FS_READ_CAPABILITY.into(),
            scope: Some("/tmp/modus-admission-probe-scope".into()),
        }],
        limits: PluginDeclaredLimits {
            fuel: 1_000_000,
            memory: 8 * 1024 * 1024,
        },
        expiry_epoch: 4_102_444_800,
    };
    let signature = sign_payload_with_key(&payload, signing_key);
    serde_json::json!({
        "artifact_sha256": payload.artifact_sha256,
        "plugin_id": payload.plugin_id,
        "version": payload.version,
        "capabilities_declaradas": payload.capabilities_declaradas,
        "limits": payload.limits,
        "expiry_epoch": payload.expiry_epoch,
        "signature": signature,
    })
    .to_string()
}

fn sha256(bytes: &[u8]) -> [u8; 32] {
    use sha2::Digest;
    let mut hasher = sha2::Sha256::new();
    hasher.update(bytes);
    hasher.finalize().into()
}

fn prepare_scope() {
    let scope = Path::new("/tmp/modus-admission-probe-scope");
    let _ = fs::remove_file(scope.join("inside.txt"));
    let _ = fs::remove_dir(scope);
    let _ = fs::create_dir_all(scope);
    let _ = fs::write(scope.join("inside.txt"), b"scoped-ok!");
}

fn write_config(dir: &Path, name: &str, trust_root_hex: &str, enabled: bool) -> PathBuf {
    let path = dir.join(name);
    fs::write(
        &path,
        format!(
            "{{\"trust_root_ed25519_hex\":\"{trust_root_hex}\",\"production_admission_enabled\":{enabled}}}"
        ),
    )
    .expect("config write");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).expect("config chmod");
    }
    path
}

fn catalog_entry(manifest_json: String, plugin_id: &str) -> PluginCatalogEntry {
    PluginCatalogEntry {
        plugin_id: plugin_id.into(),
        manifest_json,
        artifact_bytes: ARTIFACT.to_vec(),
    }
}

fn run_scenario(
    config_path: &Path,
    entries: Vec<PluginCatalogEntry>,
    cgroup_root: Option<&Path>,
) -> ScenarioRecord {
    let before = worker_dir_count(cgroup_root);
    let gate = ProductionAdmissionGate::from_install_config(config_path);
    let mut catalog = InMemoryPluginCatalog::new(entries);
    let report = execute_plugin_catalog(&mut catalog, &gate, ENTRYPOINT);
    let after = worker_dir_count(cgroup_root);
    match report.outcomes.as_slice() {
        [PluginCatalogOutcome::Executed { .. }] => ScenarioRecord {
            decision: "admit".into(),
            reason: None,
            before_spawn: false,
            worker_dirs_before: before,
            worker_dirs_after: after,
        },
        [PluginCatalogOutcome::Rejected { rejection, .. }] => {
            let reason = rejection.reason();
            // beforeSpawn is derived, never a literal: a deny is pre-spawn when
            // no new worker cgroup appeared AND the rejection variant is one of
            // the pre-spawn classes (config/disabled/platform/manifest). The
            // variant prefix check mirrors the enum structure, not a substring
            // of an arbitrary message.
            let pre_spawn_variant = reason.starts_with("config-")
                || reason == "production-disabled"
                || reason.starts_with("platform-missing-")
                || reason.starts_with("manifest-");
            ScenarioRecord {
                decision: "deny".into(),
                reason: Some(reason),
                before_spawn: pre_spawn_variant && after == before,
                worker_dirs_before: before,
                worker_dirs_after: after,
            }
        }
        other => ScenarioRecord {
            decision: format!("unexpected-outcome-count-{}", other.len()),
            reason: None,
            before_spawn: false,
            worker_dirs_before: before,
            worker_dirs_after: after,
        },
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    let output = args
        .windows(2)
        .find(|pair| pair[0] == "--output")
        .map(|pair| PathBuf::from(&pair[1]));
    let cgroup_root = args
        .windows(2)
        .find(|pair| pair[0] == "--cgroup-root")
        .map(|pair| PathBuf::from(&pair[1]));
    let mode = args
        .windows(2)
        .find(|pair| pair[0] == "--mode")
        .map(|pair| pair[1].clone())
        .unwrap_or_else(|| "seed".into());
    let Some(output) = output else {
        eprintln!(
            "usage: modus-plugin-admission-probe --output <path> [--cgroup-root <path>] [--mode seed|outside-seed]"
        );
        return ExitCode::from(2);
    };

    prepare_scope();
    let signing_key = fresh_signing_key();
    let trust_root = verifying_key_bytes_for_signing_key(&signing_key);
    let trust_root_hex = hex::encode(trust_root);
    let scratch =
        std::env::temp_dir().join(format!("modus-admission-probe-{}", std::process::id()));
    let _ = fs::remove_dir_all(&scratch);
    fs::create_dir_all(&scratch).expect("scratch dir");

    let valid_config = write_config(&scratch, "valid.json", &trust_root_hex, true);
    let valid_entry = catalog_entry(
        manifest_json(ARTIFACT, &signing_key, VALID_PLUGIN),
        VALID_PLUGIN,
    );

    let mut scenarios = serde_json::Map::new();

    if mode == "seed" {
        // Positive control: a gate that always denies would fail this probe.
        scenarios.insert(
            "positiveValid".into(),
            serde_json::to_value(run_scenario(
                &valid_config,
                vec![valid_entry.clone()],
                cgroup_root.as_deref(),
            ))
            .expect("serialize"),
        );

        // Missing config file entirely.
        scenarios.insert(
            "missingConfig".into(),
            serde_json::to_value(run_scenario(
                &scratch.join("does-not-exist.json"),
                vec![valid_entry.clone()],
                cgroup_root.as_deref(),
            ))
            .expect("serialize"),
        );

        // Malformed JSON.
        let malformed = scratch.join("malformed.json");
        fs::write(&malformed, "{not json").expect("write malformed");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&malformed, fs::Permissions::from_mode(0o644)).expect("chmod");
        }
        scenarios.insert(
            "malformedConfig".into(),
            serde_json::to_value(run_scenario(
                &malformed,
                vec![valid_entry.clone()],
                cgroup_root.as_deref(),
            ))
            .expect("serialize"),
        );

        // Symlinked config is unprotected even when the target is fine.
        let link = scratch.join("linked.json");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&valid_config, &link).expect("symlink");
        #[cfg(windows)]
        {
            // Windows symlink creation needs privilege; copy instead and record
            // the scenario as not-applicable via missing file semantics.
            let _ = &link;
        }
        if link.exists() {
            scenarios.insert(
                "symlinkConfig".into(),
                serde_json::to_value(run_scenario(
                    &link,
                    vec![valid_entry.clone()],
                    cgroup_root.as_deref(),
                ))
                .expect("serialize"),
            );
        }

        // World-writable config is unprotected.
        #[cfg(unix)]
        {
            let writable = write_config(&scratch, "writable.json", &trust_root_hex, true);
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&writable, fs::Permissions::from_mode(0o666)).expect("chmod 666");
            scenarios.insert(
                "worldWritableConfig".into(),
                serde_json::to_value(run_scenario(
                    &writable,
                    vec![valid_entry.clone()],
                    cgroup_root.as_deref(),
                ))
                .expect("serialize"),
            );
        }

        // production_admission_enabled=false denies before platform assessment.
        let disabled = write_config(&scratch, "disabled.json", &trust_root_hex, false);
        scenarios.insert(
            "disabledGate".into(),
            serde_json::to_value(run_scenario(
                &disabled,
                vec![valid_entry.clone()],
                cgroup_root.as_deref(),
            ))
            .expect("serialize"),
        );

        // Invalid signature with an otherwise valid config.
        let mut bad_manifest = manifest_json(ARTIFACT, &signing_key, VALID_PLUGIN);
        let pos = bad_manifest
            .rfind("\"signature\":\"")
            .expect("signature field")
            + 13;
        let replacement = if &bad_manifest[pos..pos + 2] == "00" {
            "01"
        } else {
            "00"
        };
        bad_manifest.replace_range(pos..pos + 2, replacement);
        scenarios.insert(
            "invalidSignature".into(),
            serde_json::to_value(run_scenario(
                &valid_config,
                vec![catalog_entry(bad_manifest, VALID_PLUGIN)],
                cgroup_root.as_deref(),
            ))
            .expect("serialize"),
        );

        // The committed test trust root is rejected in release builds.
        let test_root_hex = hex::encode(TEST_VERIFYING_KEY_BYTES);
        let test_root_config = write_config(&scratch, "test-root.json", &test_root_hex, true);
        scenarios.insert(
            "testTrustRoot".into(),
            serde_json::to_value(run_scenario(
                &test_root_config,
                vec![valid_entry.clone()],
                cgroup_root.as_deref(),
            ))
            .expect("serialize"),
        );
    } else {
        // outside-seed: valid config + enabled on a platform missing the
        // delegated cgroup (process outside the seed cgroup) — must deny with
        // platform-missing-*.
        scenarios.insert(
            "platformMissing".into(),
            serde_json::to_value(run_scenario(
                &valid_config,
                vec![valid_entry.clone()],
                cgroup_root.as_deref(),
            ))
            .expect("serialize"),
        );
    }

    let report = ProbeReport {
        schema_version: 1,
        probe_set: "SEC-admission".into(),
        mode: mode.clone(),
        platform: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        gate_config_error: None,
        scenarios,
        outcome: "recorded".into(),
    };
    let json = serde_json::to_string_pretty(&report).expect("report serialization");
    fs::write(&output, &json).expect("report write");
    println!("{json}");
    let _ = fs::remove_dir_all(&scratch);
    ExitCode::SUCCESS
}
