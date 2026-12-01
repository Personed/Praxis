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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeOperation {
    Create,
    Prompt,
    Abort,
    Dispose,
    ListRuns,
}

impl RuntimeOperation {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Create => RUNTIME_CREATE,
            Self::Prompt => RUNTIME_PROMPT,
            Self::Abort => RUNTIME_ABORT,
            Self::Dispose => RUNTIME_DISPOSE,
            Self::ListRuns => RUNTIME_LIST_RUNS,
        }
    }

    pub fn parse(value: &str) -> Result<Self, ReverseRuntimeContractError> {
        match value {
            RUNTIME_CREATE => Ok(Self::Create),
            RUNTIME_PROMPT => Ok(Self::Prompt),
            RUNTIME_ABORT => Ok(Self::Abort),
            RUNTIME_DISPOSE => Ok(Self::Dispose),
            RUNTIME_LIST_RUNS => Ok(Self::ListRuns),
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
