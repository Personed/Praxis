use serde_json::{Map, Value};

const MAX_TIMEOUT_MS: i64 = 2_147_483_647;

/// Pure shadow scheduler-tick owner. It composes scan/admission capability outputs, lease state,
/// and lifecycle events into the exact ordering of timer, publication, runtime-start, and
/// cancellation effects a future Rust scheduler must perform. It owns no timers, store writes,
/// runtime calls, IPC, subscriptions, or production behavior.
pub fn translate_scheduler_tick(context: &Value, input: &Value) -> Result<Value, String> {
    let context = validate_context(context)?;
    let input = object(input, "invalid-input")?;
    reject_unknown(
        input,
        &["type", "now", "scanMissed", "scanDue", "admitDue"],
        "invalid-input",
    )?;
    let operation = required_str(input, "type", "invalid-input")?;
    let now = required_str(input, "now", "invalid-input")?;
    parse_instant(now)?;

    match operation {
        "wake" => translate_wake(&context, input, now),
        "tick" => translate_tick(&context, input, now),
        "windowClosed" => translate_close_or_stop(&context, false),
        "stop" => translate_close_or_stop(&context, true),
        _ => Err("invalid-input".to_string()),
    }
}

fn translate_wake(
    context: &Map<String, Value>,
    input: &Map<String, Value>,
    now: &str,
) -> Result<Value, String> {
    if input.get("admitDue").is_some_and(|value| !value.is_null()) {
        return Err("invalid-input".to_string());
    }
    let scan_missed = validate_scan_missed(object_input(input, "scanMissed")?, now)?;
    let scan_due = validate_scan_due(object_input(input, "scanDue")?, now)?;
    if !open(context) {
        return Ok(inactive_result("wake", context));
    }
    if !scan_due["actions"].as_array().is_some_and(Vec::is_empty) {
        return Err("invalid-scan-due".to_string());
    }
    let mut effects = Vec::new();
    let mut publications = Vec::new();
    for interval in scan_missed["intervals"]
        .as_array()
        .cloned()
        .unwrap_or_default()
    {
        effects.push(serde_json::json!({ "type": "recordMissedInterval", "interval": interval }));
        publications.push(serde_json::json!({
            "type": "publishExecution",
            "source": "missed-record",
            "automationId": interval["automationId"],
            "triggerKey": format!("missed:{}:{}:{}", interval["automationId"].as_str().unwrap_or_default(), interval["first"].as_str().unwrap_or_default(), interval["last"].as_str().unwrap_or_default()),
        }));
    }
    let timer = schedule_timer(&mut effects, now, &scan_due["nextWakeAt"])?;
    Ok(result(
        "wake",
        true,
        effects,
        publications,
        Vec::new(),
        timer.clone(),
        none_lease(),
        state(true, false, timer["timerAt"].clone()),
    ))
}

fn translate_tick(
    context: &Map<String, Value>,
    input: &Map<String, Value>,
    now: &str,
) -> Result<Value, String> {
    if input
        .get("scanMissed")
        .is_some_and(|value| !value.is_null())
    {
        return Err("invalid-input".to_string());
    }
    let scan_due = validate_scan_due(object_input(input, "scanDue")?, now)?;
    let admit_due = validate_admit_due(object_input(input, "admitDue")?, now)?;
    if admit_due["nextWakeAt"] != scan_due["nextWakeAt"] {
        return Err("inconsistent-next-wake".to_string());
    }
    if !open(context) {
        return Ok(inactive_result("tick", context));
    }

    let claims = admit_due["claims"].as_array().cloned().unwrap_or_default();
    let runtime_ids = admit_due["runtimeStarts"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|start| {
            object(&start, "invalid-admit-due")?
                .get("executionId")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(str::to_string)
                .ok_or_else(|| "invalid-admit-due".to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let claimed_ids = claims
        .iter()
        .filter(|claim| claim["kind"].as_str() == Some("claimed"))
        .filter_map(|claim| claim["execution"]["id"].as_str().map(str::to_string))
        .collect::<Vec<_>>();
    if claimed_ids != runtime_ids {
        return Err("inconsistent-runtime-starts".to_string());
    }

    let mut effects = Vec::new();
    let mut publications = Vec::new();
    let mut starts = Vec::new();
    for claim in claims {
        let kind = claim["kind"].as_str().unwrap_or_default();
        if let Some(execution) = claim.get("execution").filter(|value| !value.is_null()) {
            let execution_id = execution["id"]
                .as_str()
                .ok_or_else(|| "invalid-admit-due".to_string())?;
            let publish = serde_json::json!({
                "type": "publishExecution",
                "source": "claim",
                "executionId": execution_id,
                "claimKind": kind,
            });
            effects.push(publish.clone());
            publications.push(publish);
        }
        if kind == "claimed" {
            let execution_id = claim["execution"]["id"]
                .as_str()
                .ok_or_else(|| "invalid-admit-due".to_string())?;
            let start = serde_json::json!({ "type": "runtimeStart", "executionId": execution_id });
            effects.push(start.clone());
            starts.push(serde_json::json!({ "executionId": execution_id }));
        }
    }
    for missed in admit_due["missed"].as_array().cloned().unwrap_or_default() {
        let execution_id = missed["id"]
            .as_str()
            .ok_or_else(|| "invalid-admit-due".to_string())?;
        let publish = serde_json::json!({
            "type": "publishExecution",
            "source": "admission-missed-record",
            "executionId": execution_id,
        });
        effects.push(publish.clone());
        publications.push(publish);
    }
    let timer = schedule_timer(&mut effects, now, &admit_due["nextWakeAt"])?;
    Ok(result(
        "tick",
        true,
        effects,
        publications,
        starts,
        timer.clone(),
        none_lease(),
        state(true, false, timer["timerAt"].clone()),
    ))
}

fn translate_close_or_stop(context: &Map<String, Value>, stop: bool) -> Result<Value, String> {
    let operation = if stop { "stop" } else { "windowClosed" };
    let reason = if stop {
        "Praxis is shutting down; automation cancelled."
    } else {
        "Praxis window closed; automation cancelled."
    };
    let lease = object_input(context, "activeLease")?;
    let mut effects = vec![serde_json::json!({ "type": "clearTimer" })];
    let mut publications = Vec::new();
    let occupied = lease["occupied"].as_bool() == Some(true);
    let can_cancel = occupied
        && lease["terminalizing"].as_bool() != Some(true)
        && lease["cancellationReason"].is_null();
    let lease_plan = if can_cancel {
        let execution_id = lease["executionId"]
            .as_str()
            .ok_or_else(|| "invalid-context".to_string())?;
        effects.push(serde_json::json!({
            "type": "cancelActive",
            "executionId": execution_id,
            "reason": reason,
            "persistsStatus": "cancelling",
            "publishesExecution": true,
            "clearsDeadline": true,
        }));
        publications.push(serde_json::json!({
            "type": "publishExecution",
            "source": "cancellation",
            "executionId": execution_id,
        }));
        if let Some(session_id) = lease["sessionId"].as_str() {
            effects.push(serde_json::json!({ "type": "runtimeAbort", "sessionId": session_id }));
        }
        serde_json::json!({
            "action": "cancelActive",
            "executionId": execution_id,
            "reason": reason,
            "persistsCancelling": true,
            "publishExecution": true,
            "runtimeAbort": lease["sessionId"],
        })
    } else {
        if stop && !occupied {
            effects.push(serde_json::json!({ "type": "removeRuntimeListeners" }));
        }
        serde_json::json!({ "action": if stop && !occupied { "removeRuntimeListeners" } else { "none" } })
    };
    Ok(result(
        operation,
        true,
        effects,
        publications,
        Vec::new(),
        serde_json::json!({"action":"clear","at":null,"delayMs":null,"clamped":false,"timerAt":null}),
        lease_plan,
        state(false, stop, Value::Null),
    ))
}

fn validate_context(value: &Value) -> Result<Map<String, Value>, String> {
    let context = object(value, "invalid-context")?.clone();
    reject_unknown(
        &context,
        &["windowOpen", "stopped", "timerAt", "activeLease"],
        "invalid-context",
    )?;
    if !context["windowOpen"].is_boolean() || !context["stopped"].is_boolean() {
        return Err("invalid-context".to_string());
    }
    if !context["timerAt"].is_null() {
        parse_instant(
            context["timerAt"]
                .as_str()
                .ok_or_else(|| "invalid-context".to_string())?,
        )?;
    }
    let lease = context
        .get("activeLease")
        .and_then(Value::as_object)
        .ok_or_else(|| "invalid-context".to_string())?;
    reject_unknown(
        lease,
        &[
            "executionId",
            "automationId",
            "phase",
            "occupied",
            "terminalizing",
            "admission",
            "sessionId",
            "cancellationReason",
            "serviceOpen",
        ],
        "invalid-context",
    )?;
    if !lease["occupied"].is_boolean()
        || !lease["terminalizing"].is_boolean()
        || !lease["serviceOpen"].is_boolean()
        || !matches!(
            lease["phase"].as_str(),
            Some(
                "free"
                    | "reserved"
                    | "starting"
                    | "attached"
                    | "cancelling"
                    | "terminalizing"
                    | "released"
            )
        )
        || !matches!(lease["admission"].as_str(), Some("pending" | "settled"))
    {
        return Err("invalid-context".to_string());
    }
    for key in [
        "sessionId",
        "cancellationReason",
        "executionId",
        "automationId",
    ] {
        if !lease[key].is_null() && lease[key].as_str().is_none_or(str::is_empty) {
            return Err("invalid-context".to_string());
        }
    }
    if lease["occupied"].as_bool() == Some(true)
        && (lease["executionId"].as_str().is_none_or(str::is_empty)
            || lease["automationId"].as_str().is_none_or(str::is_empty))
    {
        return Err("invalid-context".to_string());
    }
    if lease["serviceOpen"].as_bool() != context["windowOpen"].as_bool() {
        return Err("invalid-context".to_string());
    }
    Ok(context)
}

fn validate_scan_missed(scan: &Map<String, Value>, now: &str) -> Result<Value, String> {
    reject_unknown(scan, &["now", "intervals"], "invalid-scan-missed")?;
    if scan["now"].as_str() != Some(now) {
        return Err("inconsistent-now".to_string());
    }
    let intervals = scan["intervals"]
        .as_array()
        .ok_or_else(|| "invalid-scan-missed".to_string())?;
    for interval in intervals {
        let interval = object(interval, "invalid-scan-missed")?;
        reject_unknown(
            interval,
            &[
                "automationId",
                "expectedRevision",
                "first",
                "last",
                "count",
                "nextOccurrenceAt",
                "through",
            ],
            "invalid-scan-missed",
        )?;
        if interval["automationId"].as_str().is_none_or(str::is_empty)
            || !interval["expectedRevision"].is_i64()
            || !matches!(interval["count"].as_i64(), Some(count) if count > 0)
        {
            return Err("invalid-scan-missed".to_string());
        }
        for key in ["first", "last", "through"] {
            parse_instant(
                interval[key]
                    .as_str()
                    .ok_or_else(|| "invalid-scan-missed".to_string())?,
            )?;
        }
        if !interval["nextOccurrenceAt"].is_null() {
            parse_instant(
                interval["nextOccurrenceAt"]
                    .as_str()
                    .ok_or_else(|| "invalid-scan-missed".to_string())?,
            )?;
        }
    }
    Ok(Value::Object(scan.clone()))
}

fn validate_scan_due(scan: &Map<String, Value>, now: &str) -> Result<Value, String> {
    reject_unknown(scan, &["now", "actions", "nextWakeAt"], "invalid-scan-due")?;
    if scan["now"].as_str() != Some(now) {
        return Err("inconsistent-now".to_string());
    }
    if !scan["actions"].is_array() {
        return Err("invalid-scan-due".to_string());
    }
    for action in scan["actions"].as_array().unwrap() {
        let action = object(action, "invalid-scan-due")?;
        reject_unknown(
            action,
            &[
                "automationId",
                "expectedRevision",
                "triggerKey",
                "triggerKind",
                "scheduledFor",
                "nextOccurrenceAt",
                "occurredAt",
            ],
            "invalid-scan-due",
        )?;
        if action["triggerKind"].as_str() != Some("scheduled")
            || action["automationId"].as_str().is_none_or(str::is_empty)
        {
            return Err("invalid-scan-due".to_string());
        }
    }
    if !scan["nextWakeAt"].is_null() {
        parse_instant(
            scan["nextWakeAt"]
                .as_str()
                .ok_or_else(|| "invalid-scan-due".to_string())?,
        )?;
    }
    Ok(Value::Object(scan.clone()))
}

fn validate_admit_due(admit: &Map<String, Value>, now: &str) -> Result<Value, String> {
    reject_unknown(
        admit,
        &["now", "claims", "runtimeStarts", "missed", "nextWakeAt"],
        "invalid-admit-due",
    )?;
    if admit["now"].as_str() != Some(now) {
        return Err("inconsistent-now".to_string());
    }
    if !admit["claims"].is_array()
        || !admit["runtimeStarts"].is_array()
        || !admit["missed"].is_array()
    {
        return Err("invalid-admit-due".to_string());
    }
    for claim in admit["claims"].as_array().unwrap() {
        let claim = object(claim, "invalid-admit-due")?;
        reject_unknown(
            claim,
            &["automationId", "triggerKey", "kind", "execution"],
            "invalid-admit-due",
        )?;
        if !matches!(
            claim["kind"].as_str(),
            Some("claimed" | "skipped" | "duplicate" | "stale" | "disabled" | "not-due")
        ) || claim["automationId"].as_str().is_none_or(str::is_empty)
            || claim["triggerKey"].as_str().is_none_or(str::is_empty)
        {
            return Err("invalid-admit-due".to_string());
        }
        if let Some(execution) = claim.get("execution").filter(|value| !value.is_null()) {
            let execution = object(execution, "invalid-admit-due")?;
            if execution["id"].as_str().is_none_or(str::is_empty) {
                return Err("invalid-admit-due".to_string());
            }
        }
    }
    for missed in admit["missed"].as_array().unwrap() {
        if object(missed, "invalid-admit-due")?["id"]
            .as_str()
            .is_none_or(str::is_empty)
        {
            return Err("invalid-admit-due".to_string());
        }
    }
    if !admit["missed"].as_array().is_some_and(Vec::is_empty) {
        return Err("unsupported-admission-missed-ordering".to_string());
    }
    if !admit["nextWakeAt"].is_null() {
        parse_instant(
            admit["nextWakeAt"]
                .as_str()
                .ok_or_else(|| "invalid-admit-due".to_string())?,
        )?;
    }
    Ok(Value::Object(admit.clone()))
}

fn schedule_timer(effects: &mut Vec<Value>, now: &str, next_wake: &Value) -> Result<Value, String> {
    effects.push(serde_json::json!({ "type": "clearTimer" }));
    if next_wake.is_null() {
        return Ok(
            serde_json::json!({"action":"none","at":null,"delayMs":null,"clamped":false,"timerAt":null}),
        );
    }
    let at = next_wake
        .as_str()
        .ok_or_else(|| "invalid-scan-due".to_string())?;
    let raw = parse_instant(at)? - parse_instant(now)?;
    let delay = raw.clamp(0, MAX_TIMEOUT_MS);
    let clamped = raw != delay;
    effects.push(
        serde_json::json!({"type":"scheduleTimer","at":at,"delayMs":delay,"clamped":clamped}),
    );
    Ok(
        serde_json::json!({"action":"schedule","at":at,"delayMs":delay,"clamped":clamped,"timerAt":at}),
    )
}

fn inactive_result(operation: &str, context: &Map<String, Value>) -> Value {
    result(
        operation,
        false,
        Vec::new(),
        Vec::new(),
        Vec::new(),
        serde_json::json!({"action":"none","at":null,"delayMs":null,"clamped":false,"timerAt":context["timerAt"]}),
        none_lease(),
        state(
            context["windowOpen"].as_bool().unwrap_or(false),
            context["stopped"].as_bool().unwrap_or(false),
            context["timerAt"].clone(),
        ),
    )
}

#[allow(clippy::too_many_arguments)]
fn result(
    operation: &str,
    accepted: bool,
    effects: Vec<Value>,
    publications: Vec<Value>,
    starts: Vec<Value>,
    timer: Value,
    lease: Value,
    scheduler_state: Value,
) -> Value {
    serde_json::json!({
        "operation": operation,
        "accepted": accepted,
        "effects": effects,
        "publicationOrder": publications,
        "runtimeStartOrder": starts,
        "timerPlan": timer,
        "leasePlan": lease,
        "schedulerState": scheduler_state,
        "guards": {
            "noRealTimers": true,
            "noStoreWrites": true,
            "noRuntimeCalls": true,
            "noIpc": true,
            "asyncRuntimeStartOverlap": true,
            "scheduleAfterTickFinally": true,
        },
    })
}

fn state(window_open: bool, stopped: bool, timer_at: Value) -> Value {
    serde_json::json!({"windowOpen":window_open,"stopped":stopped,"timerAt":timer_at})
}

fn none_lease() -> Value {
    serde_json::json!({"action":"none"})
}

fn parse_instant(value: &str) -> Result<i64, String> {
    chrono::DateTime::parse_from_rfc3339(value)
        .map(|instant| instant.timestamp_millis())
        .map_err(|_| "invalid-instant".to_string())
}

fn open(context: &Map<String, Value>) -> bool {
    context["windowOpen"].as_bool() == Some(true) && context["stopped"].as_bool() != Some(true)
}

fn object_input<'a>(
    object: &'a Map<String, Value>,
    key: &str,
) -> Result<&'a Map<String, Value>, String> {
    object
        .get(key)
        .and_then(Value::as_object)
        .ok_or_else(|| "invalid-input".to_string())
}

fn object<'a>(value: &'a Value, error: &str) -> Result<&'a Map<String, Value>, String> {
    value.as_object().ok_or_else(|| error.to_string())
}

fn required_str<'a>(
    object: &'a Map<String, Value>,
    key: &str,
    error: &str,
) -> Result<&'a str, String> {
    object
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| error.to_string())
}

fn reject_unknown(
    object: &Map<String, Value>,
    allowed: &[&str],
    error: &str,
) -> Result<(), String> {
    if object.keys().all(|key| allowed.contains(&key.as_str())) {
        Ok(())
    } else {
        Err(error.to_string())
    }
}
