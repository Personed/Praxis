use chrono::DateTime;
use serde_json::{Map, Value};

/// Pure shadow ownership/fencing lifecycle for a future automation conductor. It plans owner
/// acquisition, takeover, heartbeat, fencing, runtime-handoff barrier, and shutdown effects without
/// owning timers, transport, SQLite writes, runtime calls, IPC, or production behavior.
pub fn translate_ownership_handoff(context: &Value, input: &Value) -> Result<Value, String> {
    let context = validate_context(context)?;
    let input = object(input, "invalid-input")?;
    reject_unknown(
        input,
        &["type", "fenceResult", "handoffResult"],
        "invalid-input",
    )?;
    let operation = required_str(input, "type", "invalid-input")?;

    match operation {
        "startup" => {
            reject_present(input, &["fenceResult", "handoffResult"])?;
            startup(&context)
        }
        "tick" => {
            reject_present(input, &["fenceResult", "handoffResult"])?;
            tick(&context)
        }
        "fenceResult" => {
            reject_present(input, &["handoffResult"])?;
            let result = required_str(input, "fenceResult", "invalid-input")?;
            fence_result(&context, result)
        }
        "runtimeHandoff" => {
            reject_present(input, &["fenceResult"])?;
            let result = required_str(input, "handoffResult", "invalid-input")?;
            runtime_handoff(&context, result)
        }
        "handoff" => {
            reject_present(input, &["fenceResult", "handoffResult"])?;
            handoff(&context)
        }
        "stop" => {
            reject_present(input, &["fenceResult", "handoffResult"])?;
            stop(&context)
        }
        _ => Err("invalid-input".to_string()),
    }
}

struct Context {
    now: String,
    now_ms: i64,
    local_instance_id: String,
    ttl_ms: i64,
    stored_owner: Option<Owner>,
    local_mode: String,
    local_fence: String,
    local_barrier: String,
    local_owner_epoch: Option<u64>,
    active_control: Option<Value>,
}

struct Owner {
    instance_id: String,
    epoch: u64,
    heartbeat_at: String,
    heartbeat_ms: i64,
    state: String,
}

fn validate_context(value: &Value) -> Result<Context, String> {
    let context = object(value, "invalid-context")?;
    reject_unknown(
        context,
        &[
            "now",
            "localInstanceId",
            "heartbeatMs",
            "ttlMs",
            "storedOwner",
            "local",
            "activeControl",
        ],
        "invalid-context",
    )?;
    let now = required_str(context, "now", "invalid-context")?.to_string();
    let now_ms = parse_instant(&now).ok_or_else(|| "invalid-context".to_string())?;
    let local_instance_id =
        required_str(context, "localInstanceId", "invalid-context")?.to_string();
    if local_instance_id.is_empty() {
        return Err("invalid-context".to_string());
    }
    let heartbeat_ms = positive_u64(context, "heartbeatMs", "invalid-context")?;
    let ttl_ms = positive_u64(context, "ttlMs", "invalid-context")?;
    if heartbeat_ms >= ttl_ms || ttl_ms > i64::MAX as u64 {
        return Err("invalid-context".to_string());
    }

    let stored_owner = match context.get("storedOwner") {
        None | Some(Value::Null) => None,
        Some(value) => Some(validate_owner(value)?),
    };

    let local_value = context
        .get("local")
        .ok_or_else(|| "invalid-context".to_string())?;
    let local = object(local_value, "invalid-context")?;
    reject_unknown(
        local,
        &["mode", "fence", "barrier", "ownerEpoch"],
        "invalid-context",
    )?;
    let local_mode = required_str(local, "mode", "invalid-context")?.to_string();
    if !matches!(
        local_mode.as_str(),
        "unowned" | "owner" | "standby" | "stopped"
    ) {
        return Err("invalid-context".to_string());
    }
    let local_fence = required_str(local, "fence", "invalid-context")?.to_string();
    if !matches!(
        local_fence.as_str(),
        "not-started" | "pending" | "accepted" | "unavailable" | "stale"
    ) {
        return Err("invalid-context".to_string());
    }
    let local_barrier = required_str(local, "barrier", "invalid-context")?.to_string();
    if !matches!(
        local_barrier.as_str(),
        "not-started"
            | "pending-fence"
            | "handoff-required"
            | "recovering"
            | "complete"
            | "blocked"
    ) {
        return Err("invalid-context".to_string());
    }
    let local_owner_epoch = match local.get("ownerEpoch") {
        None | Some(Value::Null) => None,
        Some(value) => {
            let epoch = value
                .as_u64()
                .filter(|epoch| *epoch > 0)
                .ok_or_else(|| "invalid-context".to_string())?;
            Some(epoch)
        }
    };
    if (local_mode == "owner") != local_owner_epoch.is_some() {
        return Err("invalid-context".to_string());
    }

    let active_control = match context.get("activeControl") {
        None | Some(Value::Null) => None,
        Some(value) => Some(validate_control(value)?),
    };

    Ok(Context {
        now,
        now_ms,
        local_instance_id,
        ttl_ms: ttl_ms as i64,
        stored_owner,
        local_mode,
        local_fence,
        local_barrier,
        local_owner_epoch,
        active_control,
    })
}

fn validate_owner(value: &Value) -> Result<Owner, String> {
    let owner = object(value, "invalid-owner")?;
    reject_unknown(
        owner,
        &["ownerInstanceId", "ownerEpoch", "heartbeatAt", "state"],
        "invalid-owner",
    )?;
    let instance_id = required_str(owner, "ownerInstanceId", "invalid-owner")?.to_string();
    if instance_id.is_empty() {
        return Err("invalid-owner".to_string());
    }
    let epoch = positive_u64(owner, "ownerEpoch", "invalid-owner")?;
    let heartbeat_at = required_str(owner, "heartbeatAt", "invalid-owner")?.to_string();
    let heartbeat_ms = parse_instant(&heartbeat_at).ok_or_else(|| "invalid-owner".to_string())?;
    let state = required_str(owner, "state", "invalid-owner")?.to_string();
    if !matches!(state.as_str(), "active" | "handoff" | "released") {
        return Err("invalid-owner".to_string());
    }
    Ok(Owner {
        instance_id,
        epoch,
        heartbeat_at,
        heartbeat_ms,
        state,
    })
}

fn validate_control(value: &Value) -> Result<Value, String> {
    let control = object(value, "invalid-control")?;
    reject_unknown(
        control,
        &[
            "executionId",
            "ownerInstanceId",
            "ownerEpoch",
            "automationSessionId",
            "promptUserMessageId",
            "phase",
        ],
        "invalid-control",
    )?;
    let execution_id = required_str(control, "executionId", "invalid-control")?;
    let owner_instance = required_str(control, "ownerInstanceId", "invalid-control")?;
    let session_id = required_str(control, "automationSessionId", "invalid-control")?;
    let prompt_id = required_str(control, "promptUserMessageId", "invalid-control")?;
    if execution_id.is_empty()
        || owner_instance.is_empty()
        || session_id.is_empty()
        || prompt_id.is_empty()
    {
        return Err("invalid-control".to_string());
    }
    positive_u64(control, "ownerEpoch", "invalid-control")?;
    if session_id == execution_id {
        return Err("invalid-control".to_string());
    }
    if prompt_id != format!("automation:{execution_id}") {
        return Err("invalid-control".to_string());
    }
    if !matches!(
        required_str(control, "phase", "invalid-control")?,
        "admitted"
            | "create-requested"
            | "attached"
            | "prompt-requested"
            | "cancelling"
            | "terminalizing"
            | "recovering"
    ) {
        return Err("invalid-control".to_string());
    }
    Ok(value.clone())
}

fn startup(context: &Context) -> Result<Value, String> {
    if let Some(owner) = &context.stored_owner {
        let expired = is_expired(context, owner);
        if owner.state == "active" && owner.instance_id != context.local_instance_id && !expired {
            return Ok(output(
                "standby",
                Some(owner.clone_json()),
                Vec::new(),
                Vec::new(),
                "standby",
                "not-started",
                "blocked",
                context,
            ));
        }
        if owner.state == "active" && owner.instance_id == context.local_instance_id && !expired {
            let next_owner = owner_json(&owner.instance_id, owner.epoch, &context.now, "active");
            return Ok(output(
                "retain",
                Some(next_owner),
                vec![serde_json::json!({
                    "type": "updateHeartbeat",
                    "ownerInstanceId": owner.instance_id,
                    "ownerEpoch": owner.epoch,
                    "heartbeatAt": context.now,
                })],
                vec![serde_json::json!({ "type": "fenceRuntime", "ownerEpoch": owner.epoch })],
                "owner",
                "pending",
                "pending-fence",
                context,
            ));
        }
    }

    let previous_epoch = context.stored_owner.as_ref().map_or(0, |owner| owner.epoch);
    let epoch = previous_epoch + 1;
    let decision = if context.stored_owner.is_none()
        || context
            .stored_owner
            .as_ref()
            .is_some_and(|owner| owner.state == "released")
    {
        "acquire"
    } else {
        "takeover"
    };
    let next_owner = owner_json(&context.local_instance_id, epoch, &context.now, "active");
    Ok(output(
        decision,
        Some(next_owner),
        vec![serde_json::json!({
            "type": "upsertOwner",
            "ownerInstanceId": context.local_instance_id,
            "ownerEpoch": epoch,
            "heartbeatAt": context.now,
            "state": "active",
        })],
        vec![serde_json::json!({ "type": "fenceRuntime", "ownerEpoch": epoch })],
        "owner",
        "pending",
        "pending-fence",
        context,
    ))
}

fn tick(context: &Context) -> Result<Value, String> {
    require_owner_mode(context)?;
    if !current_owner_matches(context) {
        return Ok(stale_output(context));
    }
    let owner = context.stored_owner.as_ref().unwrap();
    Ok(output(
        "renew",
        Some(owner_json(
            &owner.instance_id,
            owner.epoch,
            &context.now,
            "active",
        )),
        vec![serde_json::json!({
            "type": "updateHeartbeat",
            "ownerInstanceId": owner.instance_id,
            "ownerEpoch": owner.epoch,
            "heartbeatAt": context.now,
        })],
        Vec::new(),
        "owner",
        &context.local_fence,
        &context.local_barrier,
        context,
    ))
}

fn fence_result(context: &Context, result: &str) -> Result<Value, String> {
    require_owner_mode(context)?;
    if !matches!(result, "accepted" | "stale" | "unavailable") {
        return Err("invalid-fence-result".to_string());
    }
    if result == "stale" || !current_owner_matches(context) {
        return Ok(stale_output(context));
    }
    let epoch = context.local_owner_epoch.unwrap();
    if result == "unavailable" {
        return Ok(output(
            "fence-unavailable",
            context.stored_owner.as_ref().map(Owner::clone_json),
            Vec::new(),
            vec![serde_json::json!({ "type": "retryFence", "ownerEpoch": epoch })],
            "owner",
            "unavailable",
            "pending-fence",
            context,
        ));
    }

    let (barrier, effects) = if let Some(control) = &context.active_control {
        (
            "handoff-required",
            vec![handoff_effect("beginHandoff", control, epoch)],
        )
    } else {
        ("complete", Vec::new())
    };
    Ok(output(
        "fence-accepted",
        context.stored_owner.as_ref().map(Owner::clone_json),
        Vec::new(),
        effects,
        "owner",
        "accepted",
        barrier,
        context,
    ))
}

fn runtime_handoff(context: &Context, result: &str) -> Result<Value, String> {
    require_owner_mode(context)?;
    if !matches!(result, "complete" | "unavailable" | "stale") {
        return Err("invalid-handoff-result".to_string());
    }
    if context.local_fence != "accepted" || context.active_control.is_none() {
        return Err("invalid-lifecycle".to_string());
    }
    if result == "stale" || !current_owner_matches(context) {
        return Ok(stale_output(context));
    }
    let epoch = context.local_owner_epoch.unwrap();
    let control = context.active_control.as_ref().unwrap();
    if result == "unavailable" {
        return Ok(output(
            "handoff-unavailable",
            context.stored_owner.as_ref().map(Owner::clone_json),
            Vec::new(),
            vec![handoff_effect("retryHandoff", control, epoch)],
            "owner",
            "accepted",
            "recovering",
            context,
        ));
    }
    Ok(output(
        "handoff-complete",
        context.stored_owner.as_ref().map(Owner::clone_json),
        Vec::new(),
        Vec::new(),
        "owner",
        "accepted",
        "complete",
        context,
    ))
}

fn handoff(context: &Context) -> Result<Value, String> {
    require_owner_mode(context)?;
    if !current_owner_matches(context) {
        return Ok(stale_output(context));
    }
    let owner = context.stored_owner.as_ref().unwrap();
    Ok(output(
        "handoff",
        Some(owner_json(
            &owner.instance_id,
            owner.epoch,
            &context.now,
            "handoff",
        )),
        vec![serde_json::json!({
            "type": "markHandoff",
            "ownerInstanceId": owner.instance_id,
            "ownerEpoch": owner.epoch,
            "heartbeatAt": context.now,
            "state": "handoff",
        })],
        Vec::new(),
        "standby",
        &context.local_fence,
        "blocked",
        context,
    ))
}

fn stop(context: &Context) -> Result<Value, String> {
    if context.local_mode != "owner" || !current_owner_matches(context) {
        return Ok(output(
            "stop-local",
            context.stored_owner.as_ref().map(Owner::clone_json),
            Vec::new(),
            vec![serde_json::json!({ "type": "stopLocal" })],
            "stopped",
            &context.local_fence,
            "blocked",
            context,
        ));
    }
    let epoch = context.local_owner_epoch.unwrap();
    if let Some(control) = &context.active_control {
        return Ok(output(
            "stop-deferred",
            context.stored_owner.as_ref().map(Owner::clone_json),
            Vec::new(),
            vec![serde_json::json!({
                "type": "cancelActiveBeforeRelease",
                "executionId": control["executionId"],
                "automationSessionId": control["automationSessionId"],
                "ownerEpoch": epoch,
            })],
            "stopped",
            &context.local_fence,
            "blocked",
            context,
        ));
    }
    let owner = context.stored_owner.as_ref().unwrap();
    Ok(output(
        "release",
        Some(owner_json(
            &owner.instance_id,
            owner.epoch,
            &context.now,
            "released",
        )),
        vec![serde_json::json!({
            "type": "markReleased",
            "ownerInstanceId": owner.instance_id,
            "ownerEpoch": owner.epoch,
            "heartbeatAt": context.now,
            "state": "released",
        })],
        vec![serde_json::json!({ "type": "stopLocal" })],
        "stopped",
        &context.local_fence,
        "blocked",
        context,
    ))
}

fn stale_output(context: &Context) -> Value {
    output(
        "stale-owner",
        context.stored_owner.as_ref().map(Owner::clone_json),
        Vec::new(),
        vec![serde_json::json!({ "type": "stopLocal" })],
        "stopped",
        "stale",
        "blocked",
        context,
    )
}

#[allow(clippy::too_many_arguments)]
fn output(
    decision: &str,
    owner: Option<Value>,
    owner_writes: Vec<Value>,
    effects: Vec<Value>,
    mode: &str,
    fence: &str,
    barrier: &str,
    context: &Context,
) -> Value {
    serde_json::json!({
        "decision": decision,
        "owner": owner,
        "ownerWrites": owner_writes,
        "effects": effects,
        "lifecycle": {
            "mode": mode,
            "fence": fence,
            "barrier": barrier,
            "scheduler": scheduler(mode, fence, barrier),
        },
        "activeControl": context.active_control,
    })
}

fn scheduler(mode: &str, fence: &str, barrier: &str) -> &'static str {
    if mode == "stopped" {
        "stopped"
    } else if mode == "standby" {
        "standby"
    } else if fence == "accepted" && barrier == "complete" {
        "enabled"
    } else {
        "barrier"
    }
}

fn handoff_effect(kind: &str, control: &Value, owner_epoch: u64) -> Value {
    serde_json::json!({
        "type": kind,
        "executionId": control["executionId"],
        "automationSessionId": control["automationSessionId"],
        "promptUserMessageId": control["promptUserMessageId"],
        "ownerEpoch": owner_epoch,
    })
}

fn current_owner_matches(context: &Context) -> bool {
    context.stored_owner.as_ref().is_some_and(|owner| {
        owner.state == "active"
            && owner.instance_id == context.local_instance_id
            && Some(owner.epoch) == context.local_owner_epoch
    })
}

fn require_owner_mode(context: &Context) -> Result<(), String> {
    if context.local_mode != "owner" {
        return Err("invalid-lifecycle".to_string());
    }
    Ok(())
}

fn is_expired(context: &Context, owner: &Owner) -> bool {
    context.now_ms - owner.heartbeat_ms >= context.ttl_ms
}

fn owner_json(instance_id: &str, epoch: u64, heartbeat_at: &str, state: &str) -> Value {
    serde_json::json!({
        "ownerInstanceId": instance_id,
        "ownerEpoch": epoch,
        "heartbeatAt": heartbeat_at,
        "state": state,
    })
}

impl Owner {
    fn clone_json(&self) -> Value {
        owner_json(
            &self.instance_id,
            self.epoch,
            &self.heartbeat_at,
            &self.state,
        )
    }
}

fn parse_instant(value: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|instant| instant.timestamp_millis())
}

fn object<'a>(value: &'a Value, error: &str) -> Result<&'a Map<String, Value>, String> {
    value.as_object().ok_or_else(|| error.to_string())
}

fn reject_unknown(input: &Map<String, Value>, allowed: &[&str], error: &str) -> Result<(), String> {
    if input.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(error.to_string());
    }
    Ok(())
}

fn reject_present(input: &Map<String, Value>, keys: &[&str]) -> Result<(), String> {
    if keys.iter().any(|key| input.contains_key(*key)) {
        return Err("invalid-input".to_string());
    }
    Ok(())
}

fn required_str<'a>(
    input: &'a Map<String, Value>,
    key: &str,
    error: &str,
) -> Result<&'a str, String> {
    input
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| error.to_string())
}

fn positive_u64(input: &Map<String, Value>, key: &str, error: &str) -> Result<u64, String> {
    input
        .get(key)
        .and_then(Value::as_u64)
        .filter(|value| *value > 0)
        .ok_or_else(|| error.to_string())
}
