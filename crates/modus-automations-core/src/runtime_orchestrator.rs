use serde_json::{Map, Value};

/// Pure translation boundary between serializable agent-runtime contract results/events and the
/// ledger operations a future automation conductor must apply. `sessionId`/`executionId` on
/// operation envelopes are conductor correlation metadata, not fields of runtime result payloads.
/// This module neither invokes the runtime nor mutates the ledger; callers provide the current
/// lease/correlation context and receive the exact shadow operation/effect plan to apply elsewhere.
pub fn translate_runtime_input(lease: &Value, input: &Value) -> Result<Value, String> {
    let lease = lease_object(lease)?;
    let input = object(input, "invalid-input")?;
    let kind = required_str(input, "type")?;
    match kind {
        "operationResult" => translate_operation_result(lease, input),
        "conductorResult" => translate_conductor_result(lease, input),
        "runtimeEvent" => translate_runtime_event(lease, input),
        "storeResult" => translate_store_result(lease, input),
        _ => Err("invalid-input".to_string()),
    }
}

fn translate_operation_result(
    lease: &Map<String, Value>,
    input: &Map<String, Value>,
) -> Result<Value, String> {
    reject_unknown(
        input,
        &[
            "type",
            "operation",
            "sessionId",
            "executionId",
            "ok",
            "result",
            "error",
        ],
    )?;
    let operation = required_str(input, "operation")?;
    let ok = input
        .get("ok")
        .and_then(Value::as_bool)
        .ok_or_else(|| "invalid-input".to_string())?;
    match operation {
        "runtime.create" => translate_create(lease, input, ok),
        "runtime.prompt" => translate_prompt(lease, input, ok),
        "runtime.abort" => translate_abort(lease, input, ok),
        "runtime.dispose" => translate_dispose(lease, input, ok),
        "runtime.listRuns" => translate_list_runs(lease, input, ok),
        _ => Err("invalid-operation".to_string()),
    }
}

fn translate_create(
    lease: &Map<String, Value>,
    input: &Map<String, Value>,
    ok: bool,
) -> Result<Value, String> {
    if ok {
        if !occupied(lease) {
            return Ok(ignored("stale-create"));
        }
        if terminalizing(lease) {
            return Ok(ignored("terminalizing"));
        }
        if lease_session(lease).is_some() {
            return Ok(ignored("duplicate-create"));
        }
        let result = object_input(input, "result")?;
        let session_id = required_str(result, "id")?;
        if session_id.is_empty() {
            return Err("invalid-result".to_string());
        }
        return Ok(plan(
            vec![serde_json::json!({ "type": "sessionAttached", "sessionId": session_id })],
            vec![serde_json::json!({ "type": "evaluatePreprompt", "sessionId": session_id })],
        ));
    }

    if !occupied(lease) || terminalizing(lease) || lease_session(lease).is_some() {
        return Ok(ignored("stale-create-failure"));
    }
    let error = error_object(input)?;
    let mut op = serde_json::json!({
        "type": "failBeforePrompt",
        "message": required_str(error, "message")?,
    });
    if let Some(code) = error.get("code").and_then(Value::as_str) {
        op["code"] = Value::String(code.to_string());
    }
    Ok(plan(
        vec![op],
        vec![serde_json::json!({ "type": "persistTerminal" })],
    ))
}

fn translate_prompt(
    lease: &Map<String, Value>,
    input: &Map<String, Value>,
    ok: bool,
) -> Result<Value, String> {
    if !session_matches(lease, input)? {
        return Ok(ignored("stale-session"));
    }
    if terminalizing(lease) {
        return Ok(ignored("duplicate-terminal"));
    }
    let (outcome, error) = if ok {
        let result = object_input(input, "result")?;
        (
            required_str(result, "outcome")?.to_string(),
            result
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_string),
        )
    } else {
        let error = error_object(input)?;
        (
            "failed".to_string(),
            Some(required_str(error, "message")?.to_string()),
        )
    };
    if !matches!(outcome.as_str(), "ok" | "failed" | "aborted" | "blocked") {
        return Err("invalid-result".to_string());
    }
    let mut op = serde_json::json!({ "type": "turnSettled", "outcome": outcome });
    if let Some(error) = error {
        op["error"] = Value::String(error);
    }
    Ok(plan(
        vec![op],
        vec![serde_json::json!({ "type": "persistTerminal" })],
    ))
}

fn translate_abort(
    lease: &Map<String, Value>,
    input: &Map<String, Value>,
    ok: bool,
) -> Result<Value, String> {
    if !session_matches(lease, input)? {
        return Ok(ignored("stale-session"));
    }
    if ok {
        return Ok(plan(Vec::new(), Vec::new()));
    }
    let error = error_object(input)?;
    Ok(plan(
        vec![serde_json::json!({
            "type": "cleanupFailed",
            "message": required_str(error, "message")?,
        })],
        Vec::new(),
    ))
}

fn translate_dispose(
    lease: &Map<String, Value>,
    input: &Map<String, Value>,
    ok: bool,
) -> Result<Value, String> {
    if !session_matches(lease, input)? {
        return Ok(ignored("stale-session"));
    }
    if ok {
        if !terminalizing(lease) {
            return Ok(ignored("unexpected-dispose"));
        }
        return Ok(plan(
            vec![serde_json::json!({ "type": "cleanupSucceeded" })],
            vec![serde_json::json!({ "type": "persistTerminal" })],
        ));
    }
    let error = error_object(input)?;
    Ok(plan(
        vec![serde_json::json!({
            "type": "cleanupFailed",
            "message": required_str(error, "message")?,
        })],
        Vec::new(),
    ))
}

fn translate_list_runs(
    _lease: &Map<String, Value>,
    input: &Map<String, Value>,
    ok: bool,
) -> Result<Value, String> {
    let execution_id = required_str(input, "executionId")?;
    if required_str(input, "sessionId")?.is_empty() || execution_id.is_empty() {
        return Err("invalid-input".to_string());
    }
    if !ok {
        return Ok(ignored("best-effort-list-runs"));
    }
    let result = input
        .get("result")
        .and_then(Value::as_array)
        .ok_or_else(|| "invalid-result".to_string())?;
    let Some(run_id) = result
        .last()
        .and_then(|run| run.get("id"))
        .and_then(Value::as_str)
    else {
        return Ok(ignored("empty-run-list"));
    };
    Ok(plan(
        Vec::new(),
        vec![
            serde_json::json!({ "type": "attachRun", "executionId": execution_id, "runId": run_id }),
        ],
    ))
}

fn translate_conductor_result(
    lease: &Map<String, Value>,
    input: &Map<String, Value>,
) -> Result<Value, String> {
    reject_unknown(input, &["type", "operation", "sessionId", "ok", "error"])?;
    if required_str(input, "operation")? != "validatePreprompt" {
        return Err("invalid-operation".to_string());
    }
    if !session_matches(lease, input)? {
        return Ok(ignored("stale-session"));
    }
    if terminalizing(lease) {
        return Ok(ignored("duplicate-terminal"));
    }
    let Some(session_id) = lease_session(lease) else {
        return Ok(ignored("stale-session"));
    };
    let ok = input
        .get("ok")
        .and_then(Value::as_bool)
        .ok_or_else(|| "invalid-input".to_string())?;
    if ok {
        if lease
            .get("cancellationReason")
            .and_then(Value::as_str)
            .is_some()
            || lease.get("serviceOpen").and_then(Value::as_bool) == Some(false)
        {
            return Ok(plan(
                vec![serde_json::json!({ "type": "cancelAfterAttachBeforePrompt" })],
                vec![serde_json::json!({ "type": "runtimeDispose", "sessionId": session_id })],
            ));
        }
        return Ok(plan(
            Vec::new(),
            vec![serde_json::json!({ "type": "runtimePrompt", "sessionId": session_id })],
        ));
    }
    let error = error_object(input)?;
    let mut op = serde_json::json!({
        "type": "failBeforePrompt",
        "message": required_str(error, "message")?,
    });
    if let Some(code) = error.get("code").and_then(Value::as_str) {
        op["code"] = Value::String(code.to_string());
    }
    Ok(plan(
        vec![op],
        vec![serde_json::json!({ "type": "runtimeDispose", "sessionId": session_id })],
    ))
}

fn translate_runtime_event(
    lease: &Map<String, Value>,
    input: &Map<String, Value>,
) -> Result<Value, String> {
    reject_unknown(input, &["type", "event"])?;
    let event = object_input(input, "event")?;
    let session_id = required_str(event, "sessionId")?;
    if lease_session(lease) != Some(session_id) {
        return Ok(ignored("stale-session"));
    }
    match required_str(event, "type")? {
        "questionPending" => {
            reject_unknown(event, &["type", "sessionId"])?;
            if terminalizing(lease) {
                return Ok(ignored("terminalizing"));
            }
            Ok(plan(
                vec![serde_json::json!({ "type": "questionPending", "sessionId": session_id })],
                Vec::new(),
            ))
        }
        "turnSettled" => {
            reject_unknown(event, &["type", "sessionId", "result"])?;
            if terminalizing(lease) {
                return Ok(ignored("duplicate-terminal"));
            }
            let result = object_input(event, "result")?;
            let outcome = required_str(result, "outcome")?;
            if !matches!(outcome, "ok" | "failed" | "aborted" | "blocked") {
                return Err("invalid-event".to_string());
            }
            let mut op = serde_json::json!({ "type": "turnSettled", "outcome": outcome });
            if let Some(error) = result.get("error").and_then(Value::as_str) {
                op["error"] = Value::String(error.to_string());
            }
            Ok(plan(
                vec![op],
                vec![serde_json::json!({ "type": "persistTerminal" })],
            ))
        }
        _ => Err("invalid-event".to_string()),
    }
}

fn translate_store_result(
    lease: &Map<String, Value>,
    input: &Map<String, Value>,
) -> Result<Value, String> {
    reject_unknown(input, &["type", "operation", "ok", "error"])?;
    if required_str(input, "operation")? != "persistTerminal" {
        return Err("invalid-operation".to_string());
    }
    if !occupied(lease) || !terminalizing(lease) {
        return Ok(ignored("unexpected-terminal-persistence"));
    }
    let ok = input
        .get("ok")
        .and_then(Value::as_bool)
        .ok_or_else(|| "invalid-input".to_string())?;
    if ok {
        let effects = lease_session(lease)
            .map(|session_id| {
                vec![serde_json::json!({ "type": "runtimeListRuns", "sessionId": session_id })]
            })
            .unwrap_or_default();
        return Ok(plan(
            vec![serde_json::json!({ "type": "terminalPersisted" })],
            effects,
        ));
    }
    let error = error_object(input)?;
    Ok(plan(
        vec![serde_json::json!({
            "type": "terminalPersistFailed",
            "message": required_str(error, "message")?,
        })],
        Vec::new(),
    ))
}

fn plan(ops: Vec<Value>, effects: Vec<Value>) -> Value {
    serde_json::json!({ "ledgerOps": ops, "effects": effects })
}

fn ignored(reason: &str) -> Value {
    serde_json::json!({ "ledgerOps": [], "effects": [], "ignored": reason })
}

fn lease_object(value: &Value) -> Result<&Map<String, Value>, String> {
    object(value, "invalid-lease")
}

fn object<'a>(value: &'a Value, error: &str) -> Result<&'a Map<String, Value>, String> {
    value.as_object().ok_or_else(|| error.to_string())
}

fn object_input<'a>(
    value: &'a Map<String, Value>,
    key: &str,
) -> Result<&'a Map<String, Value>, String> {
    value
        .get(key)
        .and_then(Value::as_object)
        .ok_or_else(|| "invalid-input".to_string())
}

fn required_str<'a>(value: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid-input".to_string())
}

fn error_object(value: &Map<String, Value>) -> Result<&Map<String, Value>, String> {
    value
        .get("error")
        .and_then(Value::as_object)
        .ok_or_else(|| "invalid-error".to_string())
}

fn reject_unknown(value: &Map<String, Value>, allowed: &[&str]) -> Result<(), String> {
    if value.keys().all(|key| allowed.contains(&key.as_str())) {
        Ok(())
    } else {
        Err("invalid-input".to_string())
    }
}

fn occupied(lease: &Map<String, Value>) -> bool {
    lease
        .get("occupied")
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn terminalizing(lease: &Map<String, Value>) -> bool {
    lease
        .get("terminalizing")
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn lease_session(lease: &Map<String, Value>) -> Option<&str> {
    lease.get("sessionId").and_then(Value::as_str)
}

fn session_matches(lease: &Map<String, Value>, input: &Map<String, Value>) -> Result<bool, String> {
    Ok(lease_session(lease) == Some(required_str(input, "sessionId")?))
}
