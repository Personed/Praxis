//! Pure app-update toast projection contracts.

fn update_action(id: &str, label: &str) -> serde_json::Value {
    serde_json::json!({ "id": id, "label": label })
}

pub fn update_toast_content(state: &serde_json::Value) -> serde_json::Value {
    let status = state
        .get("status")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let version = state
        .get("version")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    match status {
        "idle" | "checking" => serde_json::Value::Null,
        "available" => {
            let action =
                if state.get("action").and_then(serde_json::Value::as_str) == Some("install") {
                    update_action("install", "Install")
                } else {
                    update_action("openReleasePage", "Download")
                };
            serde_json::json!({
                "title": format!("New version {version} available"),
                "tone": "info",
                "actions": [action],
                "dismissible": true,
                "breathe": true,
            })
        }
        "downloading" => serde_json::json!({
            "title": format!("Downloading {version}"),
            "progress": state.get("percent").cloned().unwrap_or(serde_json::Value::Null),
            "tone": "info",
            "actions": [],
            "dismissible": false,
        }),
        "ready" | "installing" => serde_json::json!({
            "title": "Restarting to update…",
            "busy": true,
            "tone": "info",
            "actions": [],
            "dismissible": false,
        }),
        "waiting-for-agents" => serde_json::json!({
            "title": "Restarts when the agent finishes",
            "detail": format!("Version {version} is ready."),
            "tone": "info",
            "actions": [update_action("restartNow", "Restart now")],
            "dismissible": false,
        }),
        "failed" => {
            if state
                .get("appliesOnQuit")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false)
            {
                return serde_json::json!({
                    "title": "The update will be applied when Praxis closes",
                    "detail": format!("Version {version} is ready."),
                    "tone": "info",
                    "actions": [],
                    "dismissible": true,
                });
            }
            let page_only = state.get("action").and_then(serde_json::Value::as_str)
                == Some("download-page")
                || !state
                    .get("retryable")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false);
            let actions = if page_only {
                vec![update_action("openReleasePage", "Download")]
            } else {
                vec![update_action("retry", "Try again")]
            };
            let mut result = serde_json::json!({
                "title": format!("Couldn't update to {version}"),
                "tone": "danger",
                "actions": actions,
                "dismissible": true,
            });
            if page_only {
                result["detail"] =
                    serde_json::Value::String("Download it from the release page.".to_string());
            }
            result
        }
        _ => serde_json::Value::Null,
    }
}
