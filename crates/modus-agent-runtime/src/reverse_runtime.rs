//! Serializable contract for runtime primitives that remain owned by Node while
//! the automation conductor migrates to Rust.
//!
//! These helpers only validate and encode the wire shape. They do not open a
//! transport, call the runtime, subscribe to events, or perform cancellation.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const RUNTIME_CREATE: &str = "runtime.create";
pub const RUNTIME_PROMPT: &str = "runtime.prompt";
pub const RUNTIME_ABORT: &str = "runtime.abort";
pub const RUNTIME_DISPOSE: &str = "runtime.dispose";
pub const RUNTIME_LIST_RUNS: &str = "runtime.listRuns";
pub const RUNTIME_BEGIN_HANDOFF: &str = "runtime.beginHandoff";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeOperation {
    Create,
    Prompt,
    Abort,
    Dispose,
    ListRuns,
    BeginHandoff,
}

impl RuntimeOperation {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Create => RUNTIME_CREATE,
            Self::Prompt => RUNTIME_PROMPT,
            Self::Abort => RUNTIME_ABORT,
            Self::Dispose => RUNTIME_DISPOSE,
            Self::ListRuns => RUNTIME_LIST_RUNS,
            Self::BeginHandoff => RUNTIME_BEGIN_HANDOFF,
        }
    }

    pub fn parse(value: &str) -> Result<Self, ReverseRuntimeContractError> {
        match value {
            RUNTIME_CREATE => Ok(Self::Create),
            RUNTIME_PROMPT => Ok(Self::Prompt),
            RUNTIME_ABORT => Ok(Self::Abort),
            RUNTIME_DISPOSE => Ok(Self::Dispose),
            RUNTIME_LIST_RUNS => Ok(Self::ListRuns),
            RUNTIME_BEGIN_HANDOFF => Ok(Self::BeginHandoff),
            _ => Err(ReverseRuntimeContractError::new("unknown-operation")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReverseRuntimeContractError {
    code: &'static str,
}

impl ReverseRuntimeContractError {
    fn new(code: &'static str) -> Self {
        Self { code }
    }

    pub fn code(&self) -> &'static str {
        self.code
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeRequest {
    pub operation: String,
    pub params: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptTurnResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub final_text: Option<String>,
    pub outcome: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RuntimeEvent {
    #[serde(rename_all = "camelCase")]
    TurnSettled {
        session_id: String,
        origin: String,
        result: PromptTurnResult,
    },
    #[serde(rename_all = "camelCase")]
    QuestionPending { session_id: String },
}

fn object<'a>(
    value: &'a Value,
    code: &'static str,
) -> Result<&'a Map<String, Value>, ReverseRuntimeContractError> {
    value
        .as_object()
        .ok_or_else(|| ReverseRuntimeContractError::new(code))
}

fn required_string(
    object: &Map<String, Value>,
    key: &str,
) -> Result<(), ReverseRuntimeContractError> {
    match object.get(key).and_then(Value::as_str) {
        Some(value) if !value.is_empty() => Ok(()),
        _ => Err(ReverseRuntimeContractError::new("invalid-params")),
    }
}

fn optional_string(
    object: &Map<String, Value>,
    key: &str,
) -> Result<(), ReverseRuntimeContractError> {
    match object.get(key) {
        None => Ok(()),
        Some(Value::String(_)) => Ok(()),
        _ => Err(ReverseRuntimeContractError::new("invalid-params")),
    }
}

fn optional_nullable_string(
    object: &Map<String, Value>,
    key: &str,
) -> Result<(), ReverseRuntimeContractError> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(()),
        Some(Value::String(_)) => Ok(()),
        _ => Err(ReverseRuntimeContractError::new("invalid-params")),
    }
}

fn optional_type(
    object: &Map<String, Value>,
    key: &str,
    predicate: fn(&Value) -> bool,
) -> Result<(), ReverseRuntimeContractError> {
    match object.get(key) {
        None => Ok(()),
        Some(value) if predicate(value) => Ok(()),
        _ => Err(ReverseRuntimeContractError::new("invalid-params")),
    }
}

fn reject_unknown(
    object: &Map<String, Value>,
    allowed: &[&str],
    code: &'static str,
) -> Result<(), ReverseRuntimeContractError> {
    if object.keys().all(|key| allowed.contains(&key.as_str())) {
        Ok(())
    } else {
        Err(ReverseRuntimeContractError::new(code))
    }
}

fn validate_create(params: &Map<String, Value>) -> Result<(), ReverseRuntimeContractError> {
    reject_unknown(
        params,
        &[
            "id",
            "workspaceId",
            "cwd",
            "title",
            "model",
            "thinkingVariant",
            "agentId",
            "parentSessionId",
            "subagentTask",
            "subagentType",
            "subagentReadOnly",
            "subagentWorktree",
        ],
        "invalid-params",
    )?;
    required_string(params, "workspaceId")?;
    required_string(params, "cwd")?;
    required_string(params, "title")?;
    for key in [
        "id",
        "model",
        "thinkingVariant",
        "agentId",
        "parentSessionId",
        "subagentTask",
        "subagentType",
    ] {
        optional_string(params, key)?;
    }
    optional_type(params, "subagentReadOnly", Value::is_boolean)?;
    optional_type(params, "subagentWorktree", Value::is_object)
}

fn validate_prompt(params: &Map<String, Value>) -> Result<(), ReverseRuntimeContractError> {
    reject_unknown(
        params,
        &[
            "sessionId",
            "message",
            "context",
            "delivery",
            "userMessageId",
            "attachments",
            "skills",
            "mode",
            "model",
            "thinkingLevel",
            "thinkingVariant",
            "planId",
        ],
        "invalid-params",
    )?;
    required_string(params, "sessionId")?;
    if !params.get("message").is_some_and(Value::is_string) {
        return Err(ReverseRuntimeContractError::new("invalid-params"));
    }
    if !params.get("context").is_some_and(Value::is_array) {
        return Err(ReverseRuntimeContractError::new("invalid-params"));
    }
    for key in [
        "userMessageId",
        "thinkingLevel",
        "thinkingVariant",
        "planId",
    ] {
        optional_string(params, key)?;
    }
    optional_type(params, "attachments", Value::is_array)?;
    optional_type(params, "skills", Value::is_array)?;
    match params.get("delivery") {
        None => {}
        Some(Value::String(value))
            if ["normal", "steer", "follow-up"].contains(&value.as_str()) => {}
        _ => return Err(ReverseRuntimeContractError::new("invalid-params")),
    }
    match params.get("mode") {
        None => {}
        Some(Value::String(value)) if ["build", "plan"].contains(&value.as_str()) => {}
        _ => return Err(ReverseRuntimeContractError::new("invalid-params")),
    }
    optional_nullable_string(params, "model")
}

fn validate_session_params(params: &Map<String, Value>) -> Result<(), ReverseRuntimeContractError> {
    reject_unknown(params, &["sessionId"], "invalid-params")?;
    required_string(params, "sessionId")
}

fn validate_begin_handoff_params(
    params: &Map<String, Value>,
) -> Result<(), ReverseRuntimeContractError> {
    reject_unknown(
        params,
        &["sessionId", "executionId", "promptUserMessageId"],
        "invalid-params",
    )?;
    for key in ["sessionId", "executionId", "promptUserMessageId"] {
        required_string(params, key)?;
    }
    Ok(())
}

pub fn validate_operation_params(
    operation: RuntimeOperation,
    params: &Value,
) -> Result<(), ReverseRuntimeContractError> {
    let object = object(params, "invalid-params")?;
    match operation {
        RuntimeOperation::Create => validate_create(object),
        RuntimeOperation::Prompt => validate_prompt(object),
        RuntimeOperation::Abort | RuntimeOperation::Dispose | RuntimeOperation::ListRuns => {
            validate_session_params(object)
        }
        RuntimeOperation::BeginHandoff => validate_begin_handoff_params(object),
    }
}

pub fn runtime_request(
    operation: RuntimeOperation,
    params: Value,
) -> Result<RuntimeRequest, ReverseRuntimeContractError> {
    validate_operation_params(operation, &params)?;
    Ok(RuntimeRequest {
        operation: operation.as_str().to_owned(),
        params,
    })
}

pub fn parse_runtime_request(value: &Value) -> Result<RuntimeRequest, ReverseRuntimeContractError> {
    let object = object(value, "invalid-request")?;
    if !object
        .keys()
        .all(|key| ["operation", "params"].contains(&key.as_str()))
    {
        return Err(ReverseRuntimeContractError::new("invalid-request"));
    }
    let operation = object
        .get("operation")
        .and_then(Value::as_str)
        .ok_or_else(|| ReverseRuntimeContractError::new("invalid-request"))?;
    let operation = RuntimeOperation::parse(operation)?;
    let params = object.get("params").cloned().unwrap_or(Value::Null);
    runtime_request(operation, params)
}

/// Validates the JSON result boundary for an operation without owning or invoking it.
/// Large session/run objects intentionally retain additive fields; the conductor only
/// requires the identity/status fields it consumes.
pub fn validate_operation_result(
    operation: RuntimeOperation,
    value: &Value,
) -> Result<(), ReverseRuntimeContractError> {
    match operation {
        RuntimeOperation::Create => {
            let object = object(value, "invalid-result")?;
            for key in [
                "id",
                "workspaceId",
                "title",
                "cwd",
                "status",
                "createdAt",
                "updatedAt",
            ] {
                required_string(object, key)
                    .map_err(|_| ReverseRuntimeContractError::new("invalid-result"))?;
            }
            Ok(())
        }
        RuntimeOperation::Prompt => validate_prompt_result(value)
            .map_err(|_| ReverseRuntimeContractError::new("invalid-result")),
        RuntimeOperation::Abort => {
            let result_object = object(value, "invalid-result")?;
            let Some(restored) = result_object.get("restored").and_then(Value::as_array) else {
                return Err(ReverseRuntimeContractError::new("invalid-result"));
            };
            for entry in restored {
                let entry = object(entry, "invalid-result")?;
                if !entry.get("text").is_some_and(Value::is_string)
                    || !entry.get("attachments").is_some_and(Value::is_array)
                {
                    return Err(ReverseRuntimeContractError::new("invalid-result"));
                }
            }
            Ok(())
        }
        RuntimeOperation::BeginHandoff => validate_begin_handoff_result(value),
        RuntimeOperation::Dispose if value.is_null() => Ok(()),
        RuntimeOperation::Dispose => Err(ReverseRuntimeContractError::new("invalid-result")),
        RuntimeOperation::ListRuns => {
            let Some(runs) = value.as_array() else {
                return Err(ReverseRuntimeContractError::new("invalid-result"));
            };
            for run in runs {
                let run = object(run, "invalid-result")?;
                for key in ["id", "sessionId", "prompt", "status", "startedAt"] {
                    required_string(run, key)
                        .map_err(|_| ReverseRuntimeContractError::new("invalid-result"))?;
                }
            }
            Ok(())
        }
    }
}

fn validate_begin_handoff_result(value: &Value) -> Result<(), ReverseRuntimeContractError> {
    let result = object(value, "invalid-result")?;
    reject_unknown(
        result,
        &[
            "runtimeInstanceId",
            "session",
            "inFlight",
            "run",
            "questionPending",
        ],
        "invalid-result",
    )?;
    if !result
        .get("runtimeInstanceId")
        .and_then(Value::as_str)
        .is_some_and(|value| !value.is_empty())
    {
        return Err(ReverseRuntimeContractError::new("invalid-result"));
    }
    if !result.get("questionPending").is_some_and(Value::is_boolean) {
        return Err(ReverseRuntimeContractError::new("invalid-result"));
    }
    if let Some(session) = result.get("session")
        && !session.is_null()
    {
        let session = object(session, "invalid-result")?;
        for key in ["id", "status"] {
            required_string(session, key)
                .map_err(|_| ReverseRuntimeContractError::new("invalid-result"))?;
        }
    }
    if let Some(in_flight) = result.get("inFlight")
        && !in_flight.is_null()
    {
        let in_flight = object(in_flight, "invalid-result")?;
        reject_unknown(
            in_flight,
            &[
                "operation",
                "executionId",
                "automationSessionId",
                "promptUserMessageId",
            ],
            "invalid-result",
        )?;
        let operation = in_flight
            .get("operation")
            .and_then(Value::as_str)
            .ok_or_else(|| ReverseRuntimeContractError::new("invalid-result"))?;
        let operation = RuntimeOperation::parse(operation)
            .map_err(|_| ReverseRuntimeContractError::new("invalid-result"))?;
        if matches!(
            operation,
            RuntimeOperation::ListRuns | RuntimeOperation::BeginHandoff
        ) {
            return Err(ReverseRuntimeContractError::new("invalid-result"));
        }
        for key in ["executionId", "automationSessionId", "promptUserMessageId"] {
            required_string(in_flight, key)
                .map_err(|_| ReverseRuntimeContractError::new("invalid-result"))?;
        }
    }
    if let Some(run) = result.get("run")
        && !run.is_null()
    {
        let run = object(run, "invalid-result")?;
        for key in ["id", "sessionId", "prompt", "status", "startedAt"] {
            required_string(run, key)
                .map_err(|_| ReverseRuntimeContractError::new("invalid-result"))?;
        }
        if !matches!(
            run.get("status").and_then(Value::as_str),
            Some("running" | "completed" | "failed" | "blocked" | "cancelled")
        ) {
            return Err(ReverseRuntimeContractError::new("invalid-result"));
        }
        if let Some(user_message_id) = run.get("userMessageId")
            && !user_message_id.is_null()
            && !user_message_id.is_string()
        {
            return Err(ReverseRuntimeContractError::new("invalid-result"));
        }
    }
    Ok(())
}

fn validate_automation_correlation(
    value: &Value,
) -> Result<Map<String, Value>, ReverseRuntimeContractError> {
    let correlation = object(value, "invalid-correlation")?;
    reject_unknown(
        correlation,
        &[
            "executionId",
            "automationSessionId",
            "ownerInstanceId",
            "ownerEpoch",
        ],
        "invalid-correlation",
    )?;
    for key in ["executionId", "automationSessionId", "ownerInstanceId"] {
        required_string(correlation, key)
            .map_err(|_| ReverseRuntimeContractError::new("invalid-correlation"))?;
    }
    if !correlation
        .get("ownerEpoch")
        .and_then(Value::as_u64)
        .is_some_and(|epoch| (1..=9_007_199_254_740_991).contains(&epoch))
    {
        return Err(ReverseRuntimeContractError::new("invalid-correlation"));
    }
    if correlation.get("automationSessionId") == correlation.get("executionId") {
        return Err(ReverseRuntimeContractError::new("invalid-correlation"));
    }
    Ok(correlation.clone())
}

fn automation_prompt_user_message_id(correlation: &Map<String, Value>) -> String {
    format!(
        "automation:{}",
        correlation["executionId"].as_str().unwrap_or_default()
    )
}

fn set_or_check_canonical(
    canonical: &mut Map<String, Value>,
    key: &str,
    expected: String,
    require_canonical: bool,
) -> Result<(), ReverseRuntimeContractError> {
    match canonical.get(key) {
        None => {
            if require_canonical {
                return Err(ReverseRuntimeContractError::new("invalid-envelope"));
            }
            canonical.insert(key.to_owned(), Value::String(expected));
        }
        Some(value) if value.as_str() == Some(expected.as_str()) => {}
        _ => return Err(ReverseRuntimeContractError::new("invalid-correlation")),
    }
    Ok(())
}

fn canonical_automation_params(
    operation: RuntimeOperation,
    correlation: &Map<String, Value>,
    params: &Value,
    require_canonical: bool,
) -> Result<Map<String, Value>, ReverseRuntimeContractError> {
    let original = object(params, "invalid-params")?;
    let mut canonical = original.clone();
    let session_id = correlation["automationSessionId"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let user_message_id = automation_prompt_user_message_id(correlation);
    match operation {
        RuntimeOperation::Create => {
            validate_create(original)?;
            set_or_check_canonical(&mut canonical, "id", session_id, require_canonical)?;
        }
        RuntimeOperation::Prompt => {
            let mut validation_input = original.clone();
            validation_input
                .entry("sessionId".to_owned())
                .or_insert_with(|| Value::String(session_id.clone()));
            validate_prompt(&validation_input)?;
            set_or_check_canonical(&mut canonical, "sessionId", session_id, require_canonical)?;
            set_or_check_canonical(
                &mut canonical,
                "userMessageId",
                user_message_id,
                require_canonical,
            )?;
        }
        RuntimeOperation::BeginHandoff => {
            reject_unknown(
                original,
                &["sessionId", "executionId", "promptUserMessageId"],
                "invalid-params",
            )?;
            set_or_check_canonical(&mut canonical, "sessionId", session_id, require_canonical)?;
            set_or_check_canonical(
                &mut canonical,
                "executionId",
                correlation["executionId"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned(),
                require_canonical,
            )?;
            set_or_check_canonical(
                &mut canonical,
                "promptUserMessageId",
                user_message_id,
                require_canonical,
            )?;
            validate_begin_handoff_params(&canonical)?;
        }
        RuntimeOperation::Abort | RuntimeOperation::Dispose | RuntimeOperation::ListRuns => {
            let mut validation_input = original.clone();
            validation_input
                .entry("sessionId".to_owned())
                .or_insert_with(|| Value::String(session_id.clone()));
            validate_session_params(&validation_input)?;
            set_or_check_canonical(&mut canonical, "sessionId", session_id, require_canonical)?;
        }
    }
    Ok(canonical)
}

/// Encodes the pure correlation/idempotency envelope a future Rust automation
/// conductor will use for fenced reverse-runtime invocations. No transport or runtime call.
pub fn automation_runtime_request(
    operation: RuntimeOperation,
    correlation_input: &Value,
    params: &Value,
) -> Result<Value, ReverseRuntimeContractError> {
    let correlation = validate_automation_correlation(correlation_input)?;
    let canonical_params = canonical_automation_params(operation, &correlation, params, false)?;
    Ok(serde_json::json!({
        "type": "automation-runtime-invocation",
        "operation": operation.as_str(),
        "params": canonical_params,
        "correlation": correlation,
        "idempotency": {
            "sessionId": correlation["automationSessionId"].clone(),
            "userMessageId": automation_prompt_user_message_id(&correlation),
        }
    }))
}

pub fn parse_automation_runtime_request(
    value: &Value,
) -> Result<Value, ReverseRuntimeContractError> {
    let envelope = object(value, "invalid-envelope")?;
    reject_unknown(
        envelope,
        &["type", "operation", "params", "correlation", "idempotency"],
        "invalid-envelope",
    )?;
    if !["type", "operation", "params", "correlation", "idempotency"]
        .iter()
        .all(|key| envelope.contains_key(*key))
        || envelope.get("type").and_then(Value::as_str) != Some("automation-runtime-invocation")
    {
        return Err(ReverseRuntimeContractError::new("invalid-envelope"));
    }
    let operation = envelope
        .get("operation")
        .and_then(Value::as_str)
        .ok_or_else(|| ReverseRuntimeContractError::new("invalid-envelope"))?;
    let operation = RuntimeOperation::parse(operation)?;
    let correlation = validate_automation_correlation(
        envelope
            .get("correlation")
            .ok_or_else(|| ReverseRuntimeContractError::new("invalid-envelope"))?,
    )?;
    let idempotency = object(
        envelope
            .get("idempotency")
            .ok_or_else(|| ReverseRuntimeContractError::new("invalid-envelope"))?,
        "invalid-envelope",
    )?;
    reject_unknown(
        idempotency,
        &["sessionId", "userMessageId"],
        "invalid-envelope",
    )?;
    if idempotency.get("sessionId") != correlation.get("automationSessionId")
        || idempotency.get("userMessageId").and_then(Value::as_str)
            != Some(automation_prompt_user_message_id(&correlation).as_str())
    {
        return Err(ReverseRuntimeContractError::new("invalid-envelope"));
    }
    let params = canonical_automation_params(
        operation,
        &correlation,
        envelope.get("params").unwrap_or(&Value::Null),
        true,
    )?;
    Ok(serde_json::json!({
        "type": "automation-runtime-invocation",
        "operation": operation.as_str(),
        "params": params,
        "correlation": correlation,
        "idempotency": idempotency,
    }))
}

fn valid_outcome(value: &str) -> bool {
    ["ok", "failed", "aborted", "blocked"].contains(&value)
}

fn validate_prompt_result(value: &Value) -> Result<(), ReverseRuntimeContractError> {
    let object = object(value, "invalid-event")?;
    reject_unknown(object, &["finalText", "outcome", "error"], "invalid-event")?;
    match object.get("outcome").and_then(Value::as_str) {
        Some(outcome) if valid_outcome(outcome) => {}
        _ => return Err(ReverseRuntimeContractError::new("invalid-event")),
    }
    optional_string(object, "finalText")?;
    optional_string(object, "error")
}

pub fn parse_runtime_event(value: &Value) -> Result<RuntimeEvent, ReverseRuntimeContractError> {
    let object = object(value, "invalid-event")?;
    let kind = object
        .get("type")
        .and_then(Value::as_str)
        .ok_or_else(|| ReverseRuntimeContractError::new("invalid-event"))?;
    match kind {
        "turnSettled" => {
            reject_unknown(
                object,
                &["type", "sessionId", "origin", "result"],
                "invalid-event",
            )?;
            required_string(object, "sessionId")?;
            match object.get("origin").and_then(Value::as_str) {
                Some("prompt" | "plan-build") => {}
                _ => return Err(ReverseRuntimeContractError::new("invalid-event")),
            }
            let result = object.get("result").cloned().unwrap_or(Value::Null);
            validate_prompt_result(&result)?;
            serde_json::from_value(value.clone())
                .map_err(|_| ReverseRuntimeContractError::new("invalid-event"))
        }
        "questionPending" => {
            reject_unknown(object, &["type", "sessionId"], "invalid-event")?;
            required_string(object, "sessionId")?;
            serde_json::from_value(value.clone())
                .map_err(|_| ReverseRuntimeContractError::new("invalid-event"))
        }
        _ => Err(ReverseRuntimeContractError::new("invalid-event")),
    }
}
