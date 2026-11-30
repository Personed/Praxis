//! pi `AgentSessionEvent` -> Modus `AgentEvent` mapping.
//!
//! Port of `apps/desktop/src/main/agent/pi-event-normalizer.ts`. The pi event is
//! taken as its JSON value; the output events are the JSON wire form of the
//! TypeScript objects (same keys, same key order, absent when `undefined`).
//! Inputs on which the TypeScript code throws a `TypeError` (reading a property
//! of `null`/`undefined`, spreading a non-iterable, trimming a non-string
//! summary) return [`NormalizeError`].

use std::fmt;

use serde_json::{Map, Value, json};

use crate::js;

/// The TypeScript normalizer would throw a `TypeError` for this event.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NormalizeError(pub String);

impl fmt::Display for NormalizeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for NormalizeError {}

/// Prefix the TypeScript `normalizePiEvent` uses when called without a state.
pub const DEFAULT_ID_PREFIX: &str = "message:";

/// Per runtime-session normalizer state (`NormalizerState`).
///
/// Only the assistant slot of `activeMessageIds` is ever written by the
/// TypeScript code (user messages produce no events), so only it is kept.
#[derive(Clone, Debug)]
pub struct PiEventNormalizer {
    session_id: String,
    id_prefix: String,
    next_fallback_id: u64,
    active_assistant_id: Option<String>,
}

impl PiEventNormalizer {
    /// `createPiEventNormalizer`: the host supplies the unique per-instance
    /// prefix (`message:<8 hex>:` in TypeScript) so fallback ids never repeat
    /// across normalizer lifetimes of the same session.
    pub fn new(session_id: impl Into<String>, id_prefix: impl Into<String>) -> Self {
        Self {
            session_id: session_id.into(),
            id_prefix: id_prefix.into(),
            next_fallback_id: 0,
            active_assistant_id: None,
        }
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    /// Normalize one pi event. `run_id` is the session's active run id (empty
    /// is treated as absent) and `now_ms` is `Date.now()` for retry deadlines.
    pub fn normalize(
        &mut self,
        event: &Value,
        run_id: Option<&str>,
        now_ms: f64,
    ) -> Result<Vec<Value>, NormalizeError> {
        if event.is_null() {
            return Err(type_error("event"));
        }
        let Some(kind) = js::prop(event, "type").and_then(Value::as_str) else {
            return Ok(Vec::new());
        };
        let run_id = run_id.filter(|id| !id.is_empty());
        let session = Value::String(self.session_id.clone());
        let mut out = Event::new(kind_name(kind), &session);
        match kind {
            "agent_start" => {}
            "agent_end" => self.active_assistant_id = None,
            "message_start" | "message_end" => {
                if message_role(js::prop(event, "message")) != Some("assistant") {
                    return Ok(Vec::new());
                }
                let id = self.message_id(js::prop(event, "message"));
                if kind == "message_end" {
                    self.active_assistant_id = None;
                }
                out.put("messageId", Some(Value::String(id)));
                if kind == "message_start" {
                    out.put("role", Some(json!("assistant")));
                }
            }
            "message_update" => return self.message_update(event, &session),
            "tool_execution_start" => {
                out.put("runId", run_id.map(|id| json!(id)));
                out.put_from(event, "toolCallId");
                out.put_from(event, "toolName");
                out.put_from(event, "args");
            }
            "tool_execution_update" => {
                out.put_from(event, "toolCallId");
                out.put(
                    "output",
                    js::prop(event, "partialResult")
                        .map(stringify)
                        .map(Value::String),
                );
            }
            "tool_execution_end" => {
                let result = js::prop(event, "result");
                out.put("runId", run_id.map(|id| json!(id)));
                out.put_from(event, "toolCallId");
                out.put_from(event, "isError");
                out.put("exitCode", tool_result_exit_code(result));
                for flag in ["aborted", "timedOut", "skipped"] {
                    if tool_result_flag(result, flag) {
                        out.put(flag, Some(json!(true)));
                    }
                }
            }
            "queue_update" => {
                out.put("steering", Some(spread(event, "steering")?));
                out.put("followUp", Some(spread(event, "followUp")?));
            }
            "compaction_start" => out.put_from(event, "reason"),
            "compaction_end" => {
                let error_message = js::prop(event, "errorMessage");
                let failed = js::truthy(error_message);
                let summary = if failed {
                    error_message.cloned()
                } else {
                    let summary =
                        js::prop(event, "result").and_then(|result| js::prop(result, "summary"));
                    compaction_summary_preview(summary)?.map(Value::String)
                };
                out.put_from(event, "reason");
                out.put_from(event, "aborted");
                out.put_from(event, "willRetry");
                if failed {
                    out.put("failed", Some(json!(true)));
                }
                if js::truthy(summary.as_ref()) {
                    out.put("summary", summary);
                }
            }
            "auto_retry_start" => {
                let mut status = Event(Map::new());
                status.put("type", Some(json!("retry")));
                status.put_from(event, "attempt");
                status.put_from(event, "maxAttempts");
                status.put("message", js::prop(event, "errorMessage").cloned());
                status.put(
                    "nextAt",
                    Some(add_to_number(now_ms, js::prop(event, "delayMs"))),
                );
                out.put("status", Some(Value::Object(status.0)));
            }
            "auto_retry_end" => {
                if !js::truthy(js::prop(event, "success")) {
                    return Ok(Vec::new());
                }
                out.put("status", Some(json!({ "type": "busy" })));
            }
            _ => return Ok(Vec::new()),
        }
        Ok(vec![Value::Object(out.0)])
    }

    fn message_update(
        &mut self,
        event: &Value,
        session: &Value,
    ) -> Result<Vec<Value>, NormalizeError> {
        let update = defined(
            js::prop(event, "assistantMessageEvent"),
            "assistantMessageEvent",
        )?;
        let kind = js::prop(update, "type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let produced = match kind {
            "text_delta" | "thinking_delta" | "thinking_end" => {
                let name = match kind {
                    "text_delta" => "message.delta",
                    "thinking_delta" => "thinking.delta",
                    _ => "thinking.completed",
                };
                let mut out = Event::new(name, session);
                out.put(
                    "messageId",
                    Some(Value::String(self.message_id(js::prop(event, "message")))),
                );
                if kind != "thinking_end" {
                    out.put_from(update, "delta");
                }
                out
            }
            "toolcall_start" | "toolcall_delta" => {
                let Some(call) = streaming_tool_call(update)? else {
                    return Ok(Vec::new());
                };
                let mut out = Event::new("tool.delta", session);
                out.put("toolCallId", js::prop(call, "id").cloned());
                out.put("toolName", js::prop(call, "name").cloned());
                let arguments = js::prop(call, "arguments").filter(|value| !value.is_null());
                out.put(
                    "args",
                    Some(arguments.cloned().unwrap_or_else(|| json!({}))),
                );
                out
            }
            _ => return Ok(Vec::new()),
        };
        Ok(vec![Value::Object(produced.0)])
    }

    fn message_id(&mut self, message: Option<&Value>) -> String {
        if let Some(explicit) = explicit_message_id(message) {
            self.active_assistant_id = Some(explicit.clone());
            return explicit;
        }
        if let Some(active) = &self.active_assistant_id {
            return active.clone();
        }
        self.next_fallback_id += 1;
        let fallback = format!("{}assistant:{}", self.id_prefix, self.next_fallback_id);
        self.active_assistant_id = Some(fallback.clone());
        fallback
    }
}

/// Insertion-ordered event object; `None` leaves the key out like `undefined`.
struct Event(Map<String, Value>);

impl Event {
    fn new(kind: &str, session: &Value) -> Self {
        let mut map = Map::new();
        map.insert("type".to_owned(), json!(kind));
        map.insert("sessionId".to_owned(), session.clone());
        Self(map)
    }

    fn put(&mut self, key: &str, value: Option<Value>) {
        if let Some(value) = value {
            self.0.insert(key.to_owned(), value);
        }
    }

    fn put_from(&mut self, source: &Value, key: &str) {
        self.put(key, js::prop(source, key).cloned());
    }
}

fn kind_name(kind: &str) -> &'static str {
    match kind {
        "agent_start" => "agent.started",
        "agent_end" => "agent.ended",
        "message_start" => "message.started",
        "message_end" => "message.completed",
        "tool_execution_start" => "tool.started",
        "tool_execution_update" => "tool.output",
        "tool_execution_end" => "tool.ended",
        "queue_update" => "queue.updated",
        "compaction_start" => "compaction.started",
        "compaction_end" => "compaction.ended",
        _ => "session.status",
    }
}

fn type_error(what: &str) -> NormalizeError {
    NormalizeError(format!(
        "Cannot read properties of null or undefined ({what})"
    ))
}

fn defined<'a>(value: Option<&'a Value>, what: &str) -> Result<&'a Value, NormalizeError> {
    value
        .filter(|value| !value.is_null())
        .ok_or_else(|| type_error(what))
}

fn explicit_message_id(message: Option<&Value>) -> Option<String> {
    let id = match message? {
        Value::Object(map) => map.get("id")?,
        _ => return None,
    };
    if id.is_null() {
        return None;
    }
    let text = js::to_js_string(id);
    (!js::trim(&text).is_empty()).then_some(text)
}

fn message_role(message: Option<&Value>) -> Option<&str> {
    match message?.as_object()?.get("role")?.as_str()? {
        role @ ("user" | "assistant") => Some(role),
        _ => None,
    }
}

/// `stringify` for tool output: text parts joined, else 2-space JSON.
fn stringify(value: &Value) -> String {
    if let Value::String(text) = value {
        return text.clone();
    }
    if let Some(Value::Array(content)) = js::prop(value, "content") {
        let text = content
            .iter()
            .filter_map(|item| js::prop(item, "text").and_then(Value::as_str))
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if !text.is_empty() {
            return if text.ends_with('\n') {
                text
            } else {
                format!("{text}\n")
            };
        }
    }
    js::json_stringify(value, "  ")
}

/// Short preview for the timeline; the full summary stays in the pi session.
fn compaction_summary_preview(summary: Option<&Value>) -> Result<Option<String>, NormalizeError> {
    if !js::truthy(summary) {
        return Ok(None);
    }
    let Some(Value::String(summary)) = summary else {
        return Err(NormalizeError("summary.trim is not a function".to_owned()));
    };
    let trimmed = js::collapse_whitespace(js::trim(summary));
    if trimmed.is_empty() {
        return Ok(None);
    }
    if js::utf16_len(&trimmed) > 120 {
        return Ok(Some(format!("{}…", js::utf16_prefix(&trimmed, 117))));
    }
    Ok(Some(trimmed))
}

/// The tool call being streamed at `contentIndex`, once it has an id.
fn streaming_tool_call(update: &Value) -> Result<Option<&Value>, NormalizeError> {
    let partial = defined(js::prop(update, "partial"), "partial")?;
    let content = defined(js::prop(partial, "content"), "partial.content")?;
    let key =
        js::prop(update, "contentIndex").map_or_else(|| "undefined".to_owned(), js::to_js_string);
    let Some(part @ Value::Object(map)) = js::index_property(content, &key) else {
        return Ok(None);
    };
    let is_call = map.get("type").and_then(Value::as_str) == Some("toolCall")
        && map
            .get("id")
            .and_then(Value::as_str)
            .is_some_and(|id| !id.is_empty());
    Ok(is_call.then_some(part))
}

fn safe_integer(value: Option<&Value>) -> Option<Value> {
    let number = value?.as_number()?.as_f64()?;
    (number.is_finite() && number.fract() == 0.0).then(|| js::number_value(number))
}

fn tool_result_exit_code(result: Option<&Value>) -> Option<Value> {
    let result = result?;
    let from_details = js::prop(result, "details")
        .and_then(|details| js::prop(details, "exitCode"))
        .filter(|value| !value.is_null());
    safe_integer(from_details.or_else(|| js::prop(result, "exitCode")))
}

fn tool_result_flag(result: Option<&Value>, flag: &str) -> bool {
    let Some(result) = result else { return false };
    let is_true = |value: Option<&Value>| value == Some(&Value::Bool(true));
    is_true(js::prop(result, flag))
        || is_true(js::prop(result, "details").and_then(|details| js::prop(details, flag)))
}

/// `[...event[key]]`: arrays copy, strings split into code points.
fn spread(event: &Value, key: &str) -> Result<Value, NormalizeError> {
    match js::prop(event, key) {
        Some(Value::Array(items)) => Ok(Value::Array(items.clone())),
        Some(Value::String(text)) => Ok(Value::Array(
            text.chars().map(|c| json!(c.to_string())).collect(),
        )),
        _ => Err(NormalizeError(format!("event.{key} is not iterable"))),
    }
}

/// `now + value` with JavaScript `+` coercion.
fn add_to_number(now: f64, value: Option<&Value>) -> Value {
    match value {
        None => Value::Null,
        Some(Value::Null) => js::number_value(now),
        Some(Value::Bool(flag)) => js::number_value(now + f64::from(u8::from(*flag))),
        Some(Value::Number(number)) => js::number_value(now + number.as_f64().unwrap_or(f64::NAN)),
        Some(other) => Value::String(format!(
            "{}{}",
            js::number_to_string(now),
            js::to_js_string(other)
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_split_inside_a_surrogate_pair_is_lossy() {
        // JavaScript keeps a lone high surrogate here; Rust strings cannot.
        let summary = json!(format!("{}😀{}", "a".repeat(116), "b".repeat(10)));
        let preview = compaction_summary_preview(Some(&summary)).unwrap().unwrap();
        assert_eq!(preview, format!("{}\u{FFFD}…", "a".repeat(116)));
    }
}
