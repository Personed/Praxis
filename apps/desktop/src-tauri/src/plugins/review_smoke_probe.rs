use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn enabled() -> bool {
    std::env::var("MODUS_REVIEW_SMOKE_PROBE").ok().as_deref() == Some("1")
}

fn boot_report_path() -> Option<PathBuf> {
    if !enabled() {
        return None;
    }
    let report = std::env::var_os("MODUS_REVIEW_SMOKE_REPORT").map(PathBuf::from)?;
    let text = report.to_string_lossy();
    let path = if let Some(stem) = text.strip_suffix(".json") {
        PathBuf::from(format!("{stem}.boot.json"))
    } else {
        PathBuf::from(format!("{text}.boot.json"))
    };
    Some(path)
}

fn now_epoch() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// Records a boot milestone for the packaged Linux review smoke probe. Without
/// the explicit probe env this is completely inert and performs no filesystem I/O.
pub fn record_boot_event(event: &str) {
    let Some(path) = boot_report_path() else {
        return;
    };
    let mut document = fs::read_to_string(&path)
        .ok()
        .and_then(|contents| serde_json::from_str::<Value>(&contents).ok())
        .filter(|value| value.is_object())
        .unwrap_or_else(|| json!({}));
    if !document.is_object() {
        document = json!({});
    }
    document["schemaVersion"] = json!(1);
    document["kind"] = json!("linux-packaged-review-smoke-boot");
    document["packaged"] = json!(true);
    if !document["events"].is_object() {
        document["events"] = json!({});
    }
    document["events"][event] = json!({
      "event": event,
      "epoch": now_epoch(),
      "pid": std::process::id(),
    });
    document["updatedEpoch"] = json!(now_epoch());

    if let Some(parent) = path.parent() {
        if fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    let temporary = path.with_extension(format!("boot-json-{}-tmp", std::process::id()));
    let Ok(serialized) = serde_json::to_vec_pretty(&document) else {
        return;
    };
    if fs::write(&temporary, serialized).is_ok() {
        let _ = fs::rename(&temporary, &path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_probe_does_not_resolve_boot_report() {
        unsafe {
            std::env::remove_var("MODUS_REVIEW_SMOKE_PROBE");
        }
        assert!(boot_report_path().is_none());
    }
}
