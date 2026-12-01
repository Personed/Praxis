use serde_json::{Map, Value};

pub const AUTOMATION_EVENT_CHANNEL: &str = "automation:event";

/// Pure shadow renderer-publication bridge. It plans exact `automation:event` frames and
/// renderer refresh effects from conductor publication decisions without emitting IPC or events.
pub fn translate_publication_batch(context: &Value, input: &Value) -> Result<Value, String> {
    let context = object(context, "invalid-context")?;
    reject_unknown(context, &["selectedAutomationId", "windowOpen"])?;
    let window_open = context
        .get("windowOpen")
        .and_then(Value::as_bool)
        .ok_or_else(|| "invalid-context".to_string())?;
    let selected = match context.get("selectedAutomationId") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) if !value.is_empty() => Some(value.clone()),
        _ => return Err("invalid-context".to_string()),
    };

    let input = object(input, "invalid-input")?;
    reject_unknown(input, &["publications"])?;
    let publications = input
        .get("publications")
        .and_then(Value::as_array)
        .ok_or_else(|| "invalid-input".to_string())?;

    let mut frames = Vec::new();
    let mut delivery_order = Vec::new();
    let mut renderer_effects = Vec::new();
    for (index, publication) in publications.iter().enumerate() {
        let publication = object(publication, "invalid-publication")?;
        reject_unknown(publication, &["type", "execution"])?;
        let payload = match required_str(publication, "type")? {
            "publishExecution" => {
                let execution = publication
                    .get("execution")
                    .ok_or_else(|| "invalid-publication".to_string())?;
                validate_execution(execution)?;
                serde_json::json!({ "type": "execution-changed", "execution": execution })
            }
            "definitionsChanged" => serde_json::json!({ "type": "definitions-changed" }),
            _ => return Err("invalid-publication".to_string()),
        };
        delivery_order
            .push(serde_json::json!({ "publication": index, "target": "localListeners" }));
        if window_open {
            delivery_order
                .push(serde_json::json!({ "publication": index, "target": "rendererIpc" }));
            frames.push(serde_json::json!({
                "channel": AUTOMATION_EVENT_CHANNEL,
                "payload": payload,
            }));
            let mut effects = vec![serde_json::json!({ "type": "refreshDefinitions" })];
            if payload["type"] == "execution-changed"
                && let Some(selected) = &selected
            {
                effects.push(serde_json::json!({
                    "type": "refreshHistory",
                    "automationId": selected,
                }));
            }
            renderer_effects.push(serde_json::json!({
                "publication": index,
                "effects": effects,
            }));
        }
    }

    Ok(serde_json::json!({
        "ipcFrames": frames,
        "deliveryOrder": delivery_order,
        "rendererEffects": renderer_effects,
        "deliveryPolicy": {
            "localListeners": "first-isolated",
            "rendererNotify": "after-local-best-effort",
            "asyncRendererRefreshOverlap": true,
            "historyGenerationGuard": true,
        },
    }))
}

fn validate_execution(value: &Value) -> Result<(), String> {
    let execution = object(value, "invalid-execution")?;
    reject_execution_unknown(
        execution,
        &[
            "id",
            "automationId",
            "automationRevision",
            "triggerKey",
            "triggerKind",
            "scheduledFor",
            "config",
            "status",
            "sessionId",
            "runId",
            "createdAt",
            "startedAt",
            "completedAt",
            "error",
            "missedFirst",
            "missedLast",
            "missedCount",
        ],
    )?;
    for key in ["id", "automationId", "triggerKey", "createdAt"] {
        if required_execution_str(execution, key)?.is_empty() {
            return Err("invalid-execution".to_string());
        }
    }
    if !execution
        .get("automationRevision")
        .and_then(Value::as_u64)
        .is_some_and(|value| value > 0)
    {
        return Err("invalid-execution".to_string());
    }
    if !matches!(
        required_execution_str(execution, "triggerKind")?,
        "scheduled" | "manual" | "missed_interval"
    ) {
        return Err("invalid-execution".to_string());
    }
    nullable_str(execution, "scheduledFor")?;
    nullable_str(execution, "sessionId")?;
    nullable_str(execution, "runId")?;
    nullable_str(execution, "startedAt")?;
    nullable_str(execution, "completedAt")?;
    if !matches!(
        required_execution_str(execution, "status")?,
        "claimed"
            | "running"
            | "waiting_for_you"
            | "cancelling"
            | "cleanup_failed"
            | "completed"
            | "failed"
            | "cancelled"
            | "interrupted"
            | "skipped"
            | "missed"
    ) {
        return Err("invalid-execution".to_string());
    }
    if let Some(error) = execution.get("error")
        && !error.is_string()
    {
        return Err("invalid-execution".to_string());
    }
    if let Some(value) = execution.get("missedFirst")
        && !value.is_string()
    {
        return Err("invalid-execution".to_string());
    }
    if let Some(value) = execution.get("missedLast")
        && !value.is_string()
    {
        return Err("invalid-execution".to_string());
    }
    if let Some(value) = execution.get("missedCount")
        && !value.is_u64()
    {
        return Err("invalid-execution".to_string());
    }
    validate_config(
        execution
            .get("config")
            .ok_or_else(|| "invalid-execution".to_string())?,
    )
}

fn validate_config(value: &Value) -> Result<(), String> {
    let config = object(value, "invalid-execution")?;
    reject_execution_unknown(
        config,
        &[
            "name",
            "instruction",
            "schedule",
            "timeZone",
            "workspaceId",
            "cwd",
            "agentId",
            "providerId",
            "modelId",
            "thinkingLevel",
            "thinkingVariant",
        ],
    )?;
    for key in [
        "name",
        "instruction",
        "timeZone",
        "workspaceId",
        "cwd",
        "providerId",
        "modelId",
    ] {
        required_execution_str(config, key)?;
    }
    nullable_str(config, "agentId")?;
    if !matches!(
        required_execution_str(config, "thinkingLevel")?,
        "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
    ) {
        return Err("invalid-execution".to_string());
    }
    if let Some(value) = config.get("thinkingVariant")
        && !value.is_string()
    {
        return Err("invalid-execution".to_string());
    }
    validate_schedule(
        config
            .get("schedule")
            .ok_or_else(|| "invalid-execution".to_string())?,
    )
}

fn validate_schedule(value: &Value) -> Result<(), String> {
    let schedule = object(value, "invalid-execution")?;
    match required_execution_str(schedule, "kind")? {
        "once" => {
            reject_execution_unknown(schedule, &["kind", "at"])?;
            required_execution_str(schedule, "at")?;
        }
        "daily" => {
            reject_execution_unknown(schedule, &["kind", "localTime"])?;
            required_execution_str(schedule, "localTime")?;
        }
        "weekly" => {
            reject_execution_unknown(schedule, &["kind", "daysOfWeek", "localTime"])?;
            required_execution_str(schedule, "localTime")?;
            let days = schedule
                .get("daysOfWeek")
                .and_then(Value::as_array)
                .ok_or_else(|| "invalid-execution".to_string())?;
            if days.is_empty()
                || days.len() > 7
                || !days
                    .iter()
                    .all(|day| day.as_u64().is_some_and(|day| day <= 6))
            {
                return Err("invalid-execution".to_string());
            }
        }
        _ => return Err("invalid-execution".to_string()),
    }
    Ok(())
}

fn nullable_str(value: &Map<String, Value>, key: &str) -> Result<(), String> {
    match value.get(key) {
        Some(Value::Null) | Some(Value::String(_)) => Ok(()),
        _ => Err("invalid-execution".to_string()),
    }
}

fn required_execution_str<'a>(value: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid-execution".to_string())
}

fn reject_execution_unknown(value: &Map<String, Value>, allowed: &[&str]) -> Result<(), String> {
    if value.keys().all(|key| allowed.contains(&key.as_str())) {
        Ok(())
    } else {
        Err("invalid-execution".to_string())
    }
}

fn object<'a>(value: &'a Value, error: &str) -> Result<&'a Map<String, Value>, String> {
    value.as_object().ok_or_else(|| error.to_string())
}

fn required_str<'a>(value: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid-input".to_string())
}

fn reject_unknown(value: &Map<String, Value>, allowed: &[&str]) -> Result<(), String> {
    if value.keys().all(|key| allowed.contains(&key.as_str())) {
        Ok(())
    } else {
        Err("invalid-input".to_string())
    }
}
