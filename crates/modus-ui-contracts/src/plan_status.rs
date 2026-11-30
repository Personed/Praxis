//! Pure plan normalization, build status, and criterion evidence contracts.

pub fn normalize_plan(plan: &serde_json::Value) -> serde_json::Value {
    if plan.get("blocks").is_some()
        && plan.get("todos").is_some()
        && plan.get("buildStatus").is_some()
        && plan.get("overview").is_some()
    {
        return plan.clone();
    }
    let mut result = plan.clone();
    if result.get("blocks").is_none() {
        result["blocks"] = serde_json::json!([{ "type": "markdown", "content": plan.get("content").cloned().unwrap_or(serde_json::Value::Null) }]);
    }
    if result.get("overview").is_none() {
        result["overview"] = serde_json::Value::String(String::new());
    }
    if result.get("todos").is_none() {
        result["todos"] = serde_json::json!([]);
    }
    if result.get("buildStatus").is_none() {
        result["buildStatus"] = serde_json::Value::String("not_built".to_string());
    }
    result
}

pub fn effective_build_status(
    plan: &serde_json::Value,
    session_working: bool,
) -> serde_json::Value {
    let status = plan
        .get("buildStatus")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    if status.as_str() == Some("building") && !session_working {
        serde_json::Value::String("not_built".to_string())
    } else {
        status
    }
}

fn required_check_label(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "tests" => "Tests",
        "typecheck" => "Typecheck",
        "lint" => "Lint",
        "build" => "Build",
        _ => return None,
    })
}

fn evidence_string<'a>(item: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    item.get(key).and_then(serde_json::Value::as_str)
}

pub fn criterion_evidence_status(
    status: &str,
    evidence: &[serde_json::Value],
    required_check_kinds: &[String],
    current_workspace_revision: Option<&str>,
) -> &'static str {
    if status != "passed" {
        return match status {
            "failed" => "failed",
            "skipped" => "skipped",
            "blocked" => "blocked",
            _ => "pending",
        };
    }
    let latest_run_id = evidence
        .last()
        .and_then(|item| evidence_string(item, "runId"));
    let Some(latest_run_id) = latest_run_id else {
        return "unverified";
    };
    if evidence
        .iter()
        .any(|item| evidence_string(item, "runId") != Some(latest_run_id))
    {
        return "unverified";
    }
    if evidence
        .iter()
        .any(|item| evidence_string(item, "status") != Some("passed"))
    {
        if evidence
            .iter()
            .any(|item| evidence_string(item, "status") == Some("failed"))
        {
            return "failed";
        }
        if evidence
            .iter()
            .any(|item| evidence_string(item, "status") == Some("skipped"))
        {
            return "skipped";
        }
        return "unverified";
    }
    if !required_check_kinds.is_empty()
        && (current_workspace_revision.is_none()
            || evidence
                .iter()
                .any(|item| evidence_string(item, "revision") != current_workspace_revision))
    {
        return "unverified";
    }
    for kind in required_check_kinds {
        let Some(label) = required_check_label(kind) else {
            return "unverified";
        };
        let has_evidence = evidence.iter().any(|item| {
            evidence_string(item, "kind") == Some("check")
                && evidence_string(item, "label") == Some(label)
                && evidence_string(item, "runId") == Some(latest_run_id)
                && evidence_string(item, "status") == Some("passed")
        });
        if !has_evidence {
            return "unverified";
        }
    }
    "passed"
}
