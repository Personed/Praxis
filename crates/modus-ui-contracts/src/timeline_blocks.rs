//! Event-stream projection for the agent timeline (`features/agent/Timeline.tsx`).
//!
//! The TypeScript builder mutates shared block objects through several lookup
//! maps; this port keeps the same aliasing by storing blocks in an arena and
//! keeping every lookup as an arena index.

use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    collect_run_sources, group_turn_work, read_run_response_model, read_run_token_usage,
    tool_render_kind, visible_subagent_prompt, visible_timeline_blocks,
};

/// Complete run-scoped source lookup supplied by the host (`RunSourcesSnapshot`).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TimelineRunSourcesSnapshot {
    pub requested_run_ids: HashSet<String>,
    pub loading_run_ids: HashSet<String>,
    pub failed_run_ids: HashSet<String>,
    pub sources_by_run: HashMap<String, Vec<Value>>,
}

fn str_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn truthy_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    str_field(value, key).filter(|text| !text.is_empty())
}

fn is_truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|n| n != 0.0),
        Some(Value::String(text)) => !text.is_empty(),
        Some(_) => true,
    }
}

fn non_empty_array(value: &Value, key: &str) -> Option<Value> {
    value
        .get(key)
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty())
        .map(|items| Value::Array(items.clone()))
}

/// Assigns like a JavaScript property write, where `undefined` drops the key.
fn assign(block: &mut Value, key: &str, value: Option<&Value>) {
    let Some(object) = block.as_object_mut() else {
        return;
    };
    match value {
        Some(value) => {
            object.insert(key.to_string(), value.clone());
        }
        None => {
            object.remove(key);
        }
    }
}

fn set(block: &mut Value, key: &str, value: Value) {
    if let Some(object) = block.as_object_mut() {
        object.insert(key.to_string(), value);
    }
}

fn is_type(block: &Value, kind: &str) -> bool {
    str_field(block, "type") == Some(kind)
}

fn is_message_role(block: &Value, role: &str) -> bool {
    is_type(block, "message") && str_field(block, "role") == Some(role)
}

fn has_render_kind(block: &Value, render: &str) -> bool {
    is_type(block, "tool")
        && tool_render_kind(str_field(block, "name").unwrap_or_default()) == render
}

fn visual_id_from_args(args: Option<&Value>) -> Option<String> {
    let value = args?.as_object()?.get("visualId")?.as_str()?.trim();
    (!value.is_empty()).then(|| value.to_string())
}

fn two_digits(bytes: &[u8]) -> Option<u32> {
    (bytes.len() == 2 && bytes.iter().all(u8::is_ascii_digit))
        .then(|| u32::from(bytes[0] - b'0') * 10 + u32::from(bytes[1] - b'0'))
}

fn digits_number(bytes: &[u8]) -> Option<i32> {
    if !bytes.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(bytes).ok()?.parse().ok()
}

/// `Date.parse` for the ECMAScript date-time string format
/// (`YYYY[-MM[-DD]][THH:mm[:ss[.sss]]][Z|±HH:mm]`). Date-only forms are UTC.
/// Date-time forms without an offset are host-local in JavaScript; this
/// portable contract reads them as UTC.
fn parse_ecma_date(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    let (year, mut rest) = match bytes.first()? {
        sign @ (b'+' | b'-') => {
            let magnitude = digits_number(bytes.get(1..7)?)?;
            if *sign == b'-' && magnitude == 0 {
                return None;
            }
            let year = if *sign == b'-' { -magnitude } else { magnitude };
            (year, &bytes[7..])
        }
        _ => (digits_number(bytes.get(..4)?)?, &bytes[4..]),
    };
    let (mut month, mut day) = (1, 1);
    if rest.first() == Some(&b'-') {
        month = two_digits(rest.get(1..3)?)?;
        rest = &rest[3..];
        if rest.first() == Some(&b'-') {
            day = two_digits(rest.get(1..3)?)?;
            rest = &rest[3..];
        }
    }
    let (mut hour, mut minute, mut second, mut millis) = (0, 0, 0, 0i64);
    let mut offset_minutes = 0i64;
    if !rest.is_empty() {
        if rest[0] != b'T' || rest.get(3) != Some(&b':') {
            return None;
        }
        hour = two_digits(rest.get(1..3)?)?;
        minute = two_digits(rest.get(4..6)?)?;
        rest = &rest[6..];
        if rest.first() == Some(&b':') {
            second = two_digits(rest.get(1..3)?)?;
            rest = &rest[3..];
            if rest.first() == Some(&b'.') {
                let digits = rest[1..].iter().take_while(|b| b.is_ascii_digit()).count();
                if digits == 0 {
                    return None;
                }
                let mut scale = 100;
                for digit in &rest[1..1 + digits.min(3)] {
                    millis += i64::from(digit - b'0') * scale;
                    scale /= 10;
                }
                rest = &rest[1 + digits..];
            }
        }
        match rest {
            [] | [b'Z'] => {}
            [sign @ (b'+' | b'-'), h1, h2, b':', m1, m2] => {
                let hours = two_digits(&[*h1, *h2])?;
                let minutes = two_digits(&[*m1, *m2])?;
                if hours > 23 || minutes > 59 {
                    return None;
                }
                let total = i64::from(hours * 60 + minutes);
                offset_minutes = if *sign == b'+' { total } else { -total };
            }
            _ => return None,
        }
        let end_of_day = hour == 24 && minute == 0 && second == 0 && millis == 0;
        if (hour > 23 && !end_of_day) || minute > 59 || second > 59 {
            return None;
        }
    }
    let date = chrono::NaiveDate::from_ymd_opt(year, month, day)?;
    let days = date
        .signed_duration_since(chrono::NaiveDate::from_ymd_opt(1970, 1, 1)?)
        .num_days();
    let seconds =
        days * 86_400 + i64::from(hour) * 3_600 + i64::from(minute) * 60 + i64::from(second)
            - offset_minutes * 60;
    let time = seconds.checked_mul(1000)?.checked_add(millis)?;
    (time.abs() <= 8_640_000_000_000_000).then_some(time)
}

fn event_time(created_at: Option<&str>, fallback_order: i64) -> i64 {
    created_at
        .filter(|text| !text.is_empty())
        .and_then(parse_ecma_date)
        .unwrap_or(fallback_order * 1000)
}

#[derive(Default)]
struct Builder {
    nodes: Vec<Value>,
    blocks: Vec<usize>,
    block_by_id: HashMap<String, usize>,
    active_assistant_message_id: Option<String>,
    active_run_id: Option<String>,
    last_user_message_block: Option<usize>,
    assistant_segment_by_message: HashMap<String, usize>,
    assistant_segment_count_by_message: HashMap<String, usize>,
    visual_tool_by_id: HashMap<String, usize>,
}

impl Builder {
    fn alloc(&mut self, block: Value) -> usize {
        self.nodes.push(block);
        self.nodes.len() - 1
    }

    fn push(&mut self, block: Value) -> usize {
        let index = self.alloc(block);
        self.blocks.push(index);
        index
    }

    fn push_indexed(&mut self, id: String, block: Value) -> usize {
        let index = self.push(block);
        self.block_by_id.insert(id, index);
        index
    }

    fn lookup(&self, id: &str) -> Option<usize> {
        self.block_by_id.get(id).copied()
    }

    fn lookup_kind(&self, id: &str, kind: &str) -> Option<usize> {
        self.lookup(id)
            .filter(|index| is_type(&self.nodes[*index], kind))
    }

    fn assistant_shell(&self, id: &str) -> Value {
        let mut block = json!({ "id": id, "type": "message", "role": "assistant", "content": "" });
        if let Some(run_id) = &self.active_run_id {
            set(&mut block, "runId", json!(run_id));
        }
        block
    }

    fn append_message_block(&mut self, block: Value) -> usize {
        let id = str_field(&block, "id").unwrap_or_default().to_string();
        let is_assistant = str_field(&block, "role") == Some("assistant");
        let index = self.push_indexed(id.clone(), block);
        if is_assistant {
            self.active_assistant_message_id = Some(id.clone());
            self.assistant_segment_by_message.insert(id.clone(), index);
            self.assistant_segment_count_by_message.insert(id, 0);
        } else {
            self.last_user_message_block = Some(index);
        }
        index
    }

    fn ensure_assistant_message_block(&mut self, message_id: &str) -> usize {
        if let Some(index) = self.lookup_kind(message_id, "message") {
            if str_field(&self.nodes[index], "role") == Some("assistant") {
                self.active_assistant_message_id = Some(message_id.to_string());
            }
            return index;
        }
        let block = self.assistant_shell(message_id);
        self.append_message_block(block)
    }

    fn assistant_text_segment(&mut self, message_id: &str) -> usize {
        let Some(current) = self.assistant_segment_by_message.get(message_id).copied() else {
            return self.ensure_assistant_message_block(message_id);
        };
        if self.blocks.last() == Some(&current) {
            self.active_assistant_message_id = Some(message_id.to_string());
            return current;
        }
        let next = self
            .assistant_segment_count_by_message
            .get(message_id)
            .copied()
            .unwrap_or(0)
            + 1;
        self.assistant_segment_count_by_message
            .insert(message_id.to_string(), next);
        let segment_id = format!("{message_id}:segment:{next}");
        let block = self.assistant_shell(&segment_id);
        let index = self.push_indexed(segment_id, block);
        self.block_by_id.insert(message_id.to_string(), index);
        self.assistant_segment_by_message
            .insert(message_id.to_string(), index);
        self.active_assistant_message_id = Some(message_id.to_string());
        index
    }

    fn append_text(&mut self, index: usize, key: &str, delta: &str) {
        let next = format!(
            "{}{delta}",
            str_field(&self.nodes[index], key).unwrap_or_default()
        );
        set(&mut self.nodes[index], key, Value::String(next));
    }

    fn upsert_tool_block(&mut self, tool_call_id: &str, tool_name: &str, args: Option<&Value>) {
        let visual_id = if tool_render_kind(tool_name) == "visual" {
            visual_id_from_args(args)
        } else {
            None
        };
        if let Some(index) = self.lookup_kind(tool_call_id, "tool") {
            assign(&mut self.nodes[index], "args", args);
            if let Some(visual_id) = visual_id {
                self.visual_tool_by_id.insert(visual_id, index);
            }
            return;
        }
        let reused = visual_id
            .as_ref()
            .and_then(|id| self.visual_tool_by_id.get(id).copied());
        if let Some(index) = reused {
            let block = &mut self.nodes[index];
            assign(block, "args", args);
            set(block, "output", json!(""));
            set(block, "isComplete", json!(false));
            set(block, "isError", json!(false));
            self.block_by_id.insert(tool_call_id.to_string(), index);
            return;
        }
        let mut block = json!({ "id": tool_call_id, "type": "tool", "name": tool_name });
        assign(&mut block, "args", args);
        set(&mut block, "output", json!(""));
        let index = self.push_indexed(tool_call_id.to_string(), block);
        if let Some(visual_id) = visual_id {
            self.visual_tool_by_id.insert(visual_id, index);
        }
    }
}

fn attach_run_metadata(block: &mut Value, event: &Value) {
    let null = Value::Null;
    if let Some(token_usage) = read_run_token_usage(event.get("tokenUsage").unwrap_or(&null)) {
        set(block, "tokenUsage", token_usage);
    }
    if let Some(model) = read_run_response_model(event.get("responseModel").unwrap_or(&null)) {
        set(block, "responseModel", model);
    }
}

fn notice(id: &str, title: &str, body: Option<&Value>, is_error: Option<bool>) -> Value {
    let mut block = json!({ "id": id, "type": "notice", "title": title });
    assign(&mut block, "body", body);
    if let Some(is_error) = is_error {
        set(&mut block, "isError", json!(is_error));
    }
    block
}

#[derive(Default)]
struct Projection {
    b: Builder,
    todo_tool_call_ids: HashSet<String>,
    subagent_tool_call_ids: HashSet<String>,
    subagents_by_child: HashMap<String, usize>,
    open_compaction_id: Option<String>,
    question_tool_by_request: HashMap<String, String>,
    plan_tool_by_hash: HashMap<String, usize>,
    active_question_tool_id: Option<String>,
    active_plan_tool_id: Option<String>,
    latest_todos: Option<usize>,
    todo_lifecycle_open: bool,
    has_rendered_any_todo_block: bool,
    todo_updates_in_flight: i64,
    order: i64,
    /// Insertion-ordered like the TypeScript `Map`.
    thought_by_message: Vec<(String, usize)>,
}

impl Projection {
    fn run_started(&mut self, event: &Value, at: i64) {
        let run_id = str_field(event, "runId").unwrap_or_default();
        let mut block =
            json!({ "id": run_id, "type": "run", "runId": run_id, "status": "running" });
        assign(&mut block, "delivery", event.get("delivery"));
        set(&mut block, "startedAt", json!(at));
        let user_message_id = truthy_str(event, "userMessageId");
        if let Some(user_message_id) = user_message_id {
            set(&mut block, "userMessageId", json!(user_message_id));
        }
        self.order += 1;
        let b = &mut self.b;
        b.push_indexed(run_id.to_string(), block);
        b.active_run_id = Some(run_id.to_string());
        let anchor = match user_message_id {
            Some(user_message_id) => b.lookup(user_message_id),
            None => b.last_user_message_block,
        };
        if let Some(anchor) = anchor.filter(|index| is_message_role(&b.nodes[*index], "user")) {
            let editable = str_field(event, "delivery") == Some("normal");
            set(&mut b.nodes[anchor], "editable", json!(editable));
        }
    }

    fn run_settled(&mut self, kind: &str, event: &Value, at: i64) {
        let run_id = str_field(event, "runId").unwrap_or_default();
        let status = &kind["run.".len()..];
        let stopped = json!("Stopped by user.");
        let body = match kind {
            "run.completed" => event.get("summary"),
            "run.failed" => event.get("message"),
            "run.blocked" => event.get("reason"),
            _ => Some(&stopped),
        };
        let b = &mut self.b;
        let index = match b.lookup_kind(run_id, "run") {
            Some(index) => index,
            None => b.push(json!({
                "id": run_id,
                "type": "run",
                "runId": run_id,
                "status": status,
                "startedAt": at,
            })),
        };
        let block = &mut b.nodes[index];
        set(block, "status", json!(status));
        if kind == "run.completed" {
            if let Some(body) = body {
                set(block, "body", body.clone());
            }
        } else {
            assign(block, "body", body);
        }
        set(block, "completedAt", json!(at));
        self.order += 1;
        if kind != "run.blocked" {
            attach_run_metadata(block, event);
        }
        if b.active_run_id.as_deref() == Some(run_id) {
            b.active_run_id = None;
        }
    }

    fn message_started(&mut self, event: &Value, at: i64) {
        let role = event.get("role").cloned().unwrap_or(Value::Null);
        let message_id = str_field(event, "messageId").unwrap_or_default();
        let mut block = json!({ "id": message_id, "type": "message" });
        set(&mut block, "role", role.clone());
        set(&mut block, "content", json!(""));
        set(&mut block, "createdAt", json!(at));
        if role.as_str() == Some("assistant")
            && let Some(active_run_id) = &self.b.active_run_id
        {
            set(&mut block, "runId", json!(active_run_id));
        }
        if let Some(attachments) = non_empty_array(event, "attachments") {
            set(&mut block, "attachments", attachments);
        }
        if let Some(chips) = event.get("contextChips").and_then(Value::as_array) {
            let chips: Vec<Value> = chips
                .iter()
                .filter(|chip| chip.get("kind").is_some_and(Value::is_string))
                .cloned()
                .collect();
            if !chips.is_empty() {
                set(&mut block, "contextChips", Value::Array(chips));
            }
        }
        if let Some(items) = non_empty_array(event, "contextItems") {
            set(&mut block, "contextItems", items);
        }
        if let Some(skills) = non_empty_array(event, "skills") {
            set(&mut block, "skills", skills);
        }
        if is_truthy(event.get("planBuild")) {
            set(&mut block, "planBuild", event["planBuild"].clone());
        }
        self.b.append_message_block(block);
    }

    fn message_delta(&mut self, event: &Value) {
        let message_id = str_field(event, "messageId").unwrap_or_default();
        let b = &mut self.b;
        let target = match b.lookup_kind(message_id, "message") {
            Some(index) if is_message_role(&b.nodes[index], "user") => index,
            Some(index) if is_message_role(&b.nodes[index], "assistant") => {
                b.assistant_text_segment(message_id)
            }
            _ => match b.active_assistant_message_id.clone() {
                Some(active) => b.assistant_text_segment(&active),
                None => b.assistant_text_segment(message_id),
            },
        };
        b.append_text(
            target,
            "content",
            str_field(event, "delta").unwrap_or_default(),
        );
    }

    fn thought_for(&self, message_id: &str) -> Option<usize> {
        self.thought_by_message
            .iter()
            .find(|(key, _)| key == message_id)
            .map(|(_, index)| *index)
    }

    fn thinking_delta(&mut self, event: &Value, at: i64) {
        let message_id = str_field(event, "messageId").unwrap_or_default();
        let target_id = if self.b.block_by_id.contains_key(message_id) {
            message_id.to_string()
        } else {
            self.b
                .active_assistant_message_id
                .clone()
                .unwrap_or_else(|| message_id.to_string())
        };
        let thought = match self.thought_for(&target_id) {
            Some(index) => index,
            None => {
                let b = &mut self.b;
                let thought_id = format!("thought:{target_id}");
                let index = b.alloc(json!({
                    "id": thought_id,
                    "type": "thought",
                    "text": "",
                    "streaming": true,
                    "startedAt": at,
                }));
                b.block_by_id.insert(thought_id, index);
                let sibling = b.lookup(&target_id);
                match sibling.and_then(|s| b.blocks.iter().position(|i| *i == s)) {
                    Some(position) => b.blocks.insert(position, index),
                    None => b.blocks.push(index),
                }
                self.thought_by_message.push((target_id, index));
                index
            }
        };
        self.b.append_text(
            thought,
            "text",
            str_field(event, "delta").unwrap_or_default(),
        );
        set(&mut self.b.nodes[thought], "streaming", json!(true));
    }

    fn message_completed(&mut self, event: &Value, at: i64) {
        let message_id = str_field(event, "messageId").unwrap_or_default();
        let b = &mut self.b;
        if let Some(index) = b.lookup(message_id)
            && is_message_role(&b.nodes[index], "assistant")
        {
            set(&mut b.nodes[index], "createdAt", json!(at));
        }
        if b.active_assistant_message_id.as_deref() == Some(message_id) {
            b.active_assistant_message_id = None;
        }
    }

    fn tool_call(&mut self, kind: &str, event: &Value) {
        let tool_call_id = str_field(event, "toolCallId").unwrap_or_default();
        let tool_name = str_field(event, "toolName").unwrap_or_default();
        let render = tool_render_kind(tool_name);
        match render.as_str() {
            "todo" => {
                if self.todo_tool_call_ids.insert(tool_call_id.to_string()) {
                    self.todo_updates_in_flight += 1;
                }
                return;
            }
            "subagent" => {
                self.subagent_tool_call_ids.insert(tool_call_id.to_string());
                return;
            }
            "question" => self.active_question_tool_id = Some(tool_call_id.to_string()),
            "plan" => self.active_plan_tool_id = Some(tool_call_id.to_string()),
            _ => {}
        }
        // Diff/visual bind live partial args; title-facing tools wait for tool.started.
        if kind == "tool.started" || render == "diff" || render == "visual" {
            self.b
                .upsert_tool_block(tool_call_id, tool_name, event.get("args"));
        }
    }

    fn tool_output(&mut self, event: &Value) {
        let tool_call_id = str_field(event, "toolCallId").unwrap_or_default();
        if self.todo_tool_call_ids.contains(tool_call_id)
            || self.subagent_tool_call_ids.contains(tool_call_id)
        {
            return;
        }
        if let Some(index) = self.b.lookup_kind(tool_call_id, "tool") {
            assign(&mut self.b.nodes[index], "output", event.get("output"));
        }
    }

    fn tool_ended(&mut self, event: &Value) {
        let tool_call_id = str_field(event, "toolCallId").unwrap_or_default();
        if self.todo_tool_call_ids.remove(tool_call_id) {
            self.todo_updates_in_flight = (self.todo_updates_in_flight - 1).max(0);
            if let Some(index) = self.latest_todos {
                let updating = self.todo_updates_in_flight > 0;
                set(&mut self.b.nodes[index], "updating", json!(updating));
            }
            return;
        }
        if self.subagent_tool_call_ids.remove(tool_call_id) {
            return;
        }
        if let Some(index) = self.b.lookup_kind(tool_call_id, "tool") {
            set(&mut self.b.nodes[index], "isComplete", json!(true));
            assign(&mut self.b.nodes[index], "isError", event.get("isError"));
        }
        if self.active_question_tool_id.as_deref() == Some(tool_call_id) {
            self.active_question_tool_id = None;
        }
        if self.active_plan_tool_id.as_deref() == Some(tool_call_id) {
            self.active_plan_tool_id = None;
        }
    }

    fn plan_updated(&mut self, event: &Value) {
        let plan = event.get("plan").cloned().unwrap_or(Value::Null);
        let hash = str_field(&plan, "hash").unwrap_or_default().to_string();
        let source_id = str_field(event, "toolCallId")
            .or(self.active_plan_tool_id.as_deref())
            .unwrap_or_default();
        let source = self
            .b
            .lookup(source_id)
            .filter(|index| has_render_kind(&self.b.nodes[*index], "plan"));
        if let Some(index) = source.or_else(|| self.plan_tool_by_hash.get(&hash).copied()) {
            set(&mut self.b.nodes[index], "plan", plan);
            self.plan_tool_by_hash.insert(hash, index);
        }
    }

    fn question_requested(&mut self, event: &Value) {
        let block = self
            .active_question_tool_id
            .as_deref()
            .and_then(|id| self.b.lookup(id))
            .filter(|index| has_render_kind(&self.b.nodes[*index], "question"));
        if let Some(index) = block {
            let request = event.get("request").cloned().unwrap_or(Value::Null);
            let request_id = str_field(&request, "id").unwrap_or_default().to_string();
            set(&mut self.b.nodes[index], "questionRequest", request);
            let tool_id = str_field(&self.b.nodes[index], "id").unwrap_or_default();
            self.question_tool_by_request
                .insert(request_id, tool_id.to_string());
        }
    }

    fn question_resolved(&mut self, event: &Value) {
        let request_id = str_field(event, "requestId").unwrap_or_default();
        let block = self
            .question_tool_by_request
            .get(request_id)
            .filter(|id| !id.is_empty())
            .and_then(|id| self.b.lookup_kind(id, "tool"));
        if let Some(index) = block {
            assign(
                &mut self.b.nodes[index],
                "questionAnswers",
                event.get("answers"),
            );
            assign(
                &mut self.b.nodes[index],
                "questionSkipped",
                event.get("skipped"),
            );
        }
    }

    fn todos_updated(&mut self, id: &str, event: &Value) {
        let todos = event.get("todos").cloned().unwrap_or_else(|| json!([]));
        let items = todos.as_array().map(Vec::as_slice).unwrap_or_default();
        let all_complete = !items.is_empty()
            && items
                .iter()
                .all(|todo| str_field(todo, "status") == Some("completed"));
        let should_render = if self.todo_lifecycle_open {
            all_complete
        } else {
            !all_complete || !self.has_rendered_any_todo_block
        };
        if should_render {
            self.latest_todos = Some(self.b.push(json!({
                "id": format!("todos:{id}"),
                "type": "todos",
                "todos": todos,
                "updating": self.todo_updates_in_flight > 0,
            })));
            self.has_rendered_any_todo_block = true;
            self.todo_lifecycle_open = !all_complete;
        }
    }

    fn subagent_started(&mut self, event: &Value) {
        let child = str_field(event, "childSessionId").unwrap_or_default();
        let block_id = format!("subagent:{child}");
        let mut block = json!({ "id": block_id, "type": "subagent", "childSessionId": child });
        assign(&mut block, "task", event.get("task"));
        assign(&mut block, "subagentType", event.get("subagentType"));
        set(&mut block, "status", json!("running"));
        if let Some(model) = truthy_str(event, "model") {
            set(&mut block, "model", json!(model));
        }
        let index = self.b.push_indexed(block_id, block);
        self.subagents_by_child.insert(child.to_string(), index);
    }

    fn subagent_updated(&mut self, event: &Value) {
        let child = str_field(event, "childSessionId").unwrap_or_default();
        let index = match self.subagents_by_child.get(child) {
            Some(index) => *index,
            None => {
                let block_id = format!("subagent:{child}");
                let block = json!({
                    "id": block_id,
                    "type": "subagent",
                    "childSessionId": child,
                    "task": "Subagent",
                    "subagentType": "worker",
                });
                let index = self.b.push_indexed(block_id, block);
                self.subagents_by_child.insert(child.to_string(), index);
                index
            }
        };
        assign(&mut self.b.nodes[index], "status", event.get("status"));
        if is_truthy(event.get("activity")) {
            set(
                &mut self.b.nodes[index],
                "activity",
                event["activity"].clone(),
            );
        }
    }

    fn checkpoint_created(&mut self, event: &Value) {
        let checkpoint = event.get("checkpoint").unwrap_or(&Value::Null);
        if str_field(checkpoint, "kind") != Some("auto") {
            return;
        }
        let Some(anchor) = truthy_str(checkpoint, "userMessageId") else {
            return;
        };
        if let Some(index) = self.b.lookup(anchor)
            && is_message_role(&self.b.nodes[index], "user")
        {
            assign(
                &mut self.b.nodes[index],
                "checkpointId",
                checkpoint.get("id"),
            );
        }
    }

    fn compaction_started(&mut self, id: &str, event: &Value) {
        let compaction_id = format!("compaction:{id}");
        self.open_compaction_id = Some(compaction_id.clone());
        let mut block = json!({ "id": compaction_id, "type": "compaction" });
        assign(&mut block, "reason", event.get("reason"));
        set(&mut block, "status", json!("running"));
        assign(&mut block, "detail", event.get("reason"));
        self.b.push_indexed(compaction_id, block);
    }

    fn compaction_ended(&mut self, id: &str, event: &Value) {
        let aborted = is_truthy(event.get("aborted"));
        let failed = is_truthy(event.get("failed"));
        let (status, detail) = if aborted {
            ("aborted", json!("Context compaction stopped"))
        } else if failed {
            let summary = event.get("summary").filter(|summary| !summary.is_null());
            (
                "error",
                summary
                    .cloned()
                    .unwrap_or_else(|| json!("Context compaction failed")),
            )
        } else {
            ("done", json!("Context compacted"))
        };
        let existing = self
            .open_compaction_id
            .as_deref()
            .and_then(|open| self.b.lookup_kind(open, "compaction"));
        let index = match existing {
            Some(index) => index,
            None => {
                let compaction_id = format!("compaction:{id}");
                let block = json!({ "id": compaction_id, "type": "compaction" });
                self.b.push_indexed(compaction_id, block)
            }
        };
        let block = &mut self.b.nodes[index];
        assign(block, "reason", event.get("reason"));
        set(block, "status", json!(status));
        set(block, "detail", detail);
        self.open_compaction_id = None;
    }

    fn apply(&mut self, item: &Value) {
        let id = str_field(item, "id").unwrap_or_default();
        let Some(event) = item.get("event") else {
            return;
        };
        let at = event_time(str_field(item, "createdAt"), self.order);
        let kind = str_field(event, "type").unwrap_or_default();
        match kind {
            "run.started" => self.run_started(event, at),
            "run.completed" | "run.failed" | "run.blocked" | "run.cancelled" => {
                self.run_settled(kind, event, at)
            }
            "message.started" => self.message_started(event, at),
            "message.delta" => self.message_delta(event),
            "thinking.delta" => self.thinking_delta(event, at),
            "thinking.completed" => {
                let message_id = str_field(event, "messageId").unwrap_or_default();
                if let Some(index) = self.thought_for(message_id) {
                    set(&mut self.b.nodes[index], "streaming", json!(false));
                    if self.b.nodes[index].get("completedAt").is_none() {
                        set(&mut self.b.nodes[index], "completedAt", json!(at));
                    }
                }
            }
            "message.completed" => self.message_completed(event, at),
            "tool.delta" | "tool.started" => self.tool_call(kind, event),
            "tool.output" => self.tool_output(event),
            "tool.ended" => self.tool_ended(event),
            "plan.updated" => self.plan_updated(event),
            "question.requested" => self.question_requested(event),
            "question.resolved" => self.question_resolved(event),
            "todos.updated" => self.todos_updated(id, event),
            "subagent.started" => self.subagent_started(event),
            "subagent.updated" => self.subagent_updated(event),
            "runtime.error" => {
                let block = notice(id, "runtime error", event.get("message"), Some(true));
                self.b.push(block);
            }
            "session.branch_changed" => {
                let branch = match event.get("branch") {
                    Some(Value::String(text)) => text.clone(),
                    Some(other) => other.to_string(),
                    None => "undefined".to_string(),
                };
                let body = json!(format!("Branch alterada para {branch}"));
                self.b.push(notice(id, "branch", Some(&body), None));
            }
            "review.started" => {
                let body = json!("Reviewing local changes…");
                self.b.push(notice(id, "review started", Some(&body), None));
            }
            "review.completed" => {
                let review = event.get("review").unwrap_or(&Value::Null);
                let failed = str_field(review, "status") == Some("failed");
                let title = if failed {
                    "review failed"
                } else {
                    "review completed"
                };
                let block = notice(id, title, review.get("summary"), Some(failed));
                self.b.push(block);
            }
            "review.failed" => {
                let block = notice(id, "review failed", event.get("message"), Some(true));
                self.b.push(block);
            }
            "checkpoint.created" => self.checkpoint_created(event),
            "checkpoint.restored" => {
                let body = json!("Files rolled back to the snapshot taken before this point.");
                self.b
                    .push(notice(id, "checkpoint restored", Some(&body), None));
            }
            "compaction.started" => self.compaction_started(id, event),
            "compaction.ended" => self.compaction_ended(id, event),
            // Permissions, harness telemetry, and queue events never render here.
            _ => {}
        }
    }

    fn finish(
        mut self,
        agent_events: &[Value],
        complete_run_sources: Option<&TimelineRunSourcesSnapshot>,
        attach_sources: bool,
    ) -> Vec<Value> {
        let b = &mut self.b;
        let run_still_running = b
            .active_run_id
            .as_deref()
            .and_then(|run_id| b.lookup_kind(run_id, "run"))
            .is_some_and(|index| str_field(&b.nodes[index], "status") == Some("running"));
        if run_still_running {
            let active = b
                .active_assistant_message_id
                .as_deref()
                .and_then(|id| b.lookup(id));
            if let Some(index) =
                active.filter(|index| is_message_role(&b.nodes[*index], "assistant"))
            {
                set(&mut b.nodes[index], "streaming", json!(true));
            }
        } else {
            let fallback = event_time(
                agent_events
                    .last()
                    .and_then(|item| str_field(item, "createdAt")),
                self.order,
            );
            for (_, index) in &self.thought_by_message {
                set(&mut b.nodes[*index], "streaming", json!(false));
                if b.nodes[*index].get("completedAt").is_none() {
                    set(&mut b.nodes[*index], "completedAt", json!(fallback));
                }
            }
        }
        if attach_sources {
            attach_final_sources(b, agent_events, complete_run_sources);
        }
        for index in &b.blocks {
            let block = &mut b.nodes[*index];
            if is_message_role(block, "user") {
                let content =
                    visible_subagent_prompt(str_field(block, "content").unwrap_or_default());
                set(block, "content", Value::String(content));
            }
        }
        b.blocks
            .iter()
            .map(|index| b.nodes[*index].clone())
            .collect()
    }
}

/// Run sources attach only to each run's final assistant segment.
fn attach_final_sources(
    b: &mut Builder,
    agent_events: &[Value],
    snapshot: Option<&TimelineRunSourcesSnapshot>,
) {
    let mut final_assistant_by_run: Vec<(String, usize)> = Vec::new();
    for index in &b.blocks {
        let block = &b.nodes[*index];
        if !is_message_role(block, "assistant") {
            continue;
        }
        let Some(run_id) = truthy_str(block, "runId") else {
            continue;
        };
        match final_assistant_by_run
            .iter_mut()
            .find(|(key, _)| key == run_id)
        {
            Some(entry) => entry.1 = *index,
            None => final_assistant_by_run.push((run_id.to_string(), *index)),
        }
    }
    for (run_id, index) in final_assistant_by_run {
        let requested = snapshot.filter(|s| s.requested_run_ids.contains(&run_id));
        let sources = match requested {
            Some(s) => s.sources_by_run.get(&run_id).cloned().unwrap_or_default(),
            None => match collect_run_sources(agent_events, &run_id) {
                Ok(sources) => sources,
                Err(_) => {
                    set(&mut b.nodes[index], "sourceStatus", json!("unavailable"));
                    continue;
                }
            },
        };
        if !sources.is_empty() {
            set(&mut b.nodes[index], "sources", Value::Array(sources));
        }
        if requested.is_some_and(|s| s.loading_run_ids.contains(&run_id)) {
            set(&mut b.nodes[index], "sourceStatus", json!("loading"));
        } else if requested.is_some_and(|s| s.failed_run_ids.contains(&run_id)) {
            set(&mut b.nodes[index], "sourceStatus", json!("unavailable"));
        }
    }
}

fn project(
    agent_events: &[Value],
    complete_run_sources: Option<&TimelineRunSourcesSnapshot>,
    attach_sources: bool,
) -> Vec<Value> {
    let mut projection = Projection::default();
    for item in agent_events {
        projection.apply(item);
    }
    projection.finish(agent_events, complete_run_sources, attach_sources)
}

/// `buildBlocks`: projects agent event items into ordered timeline blocks.
pub fn build_timeline_blocks(
    agent_events: &[Value],
    complete_run_sources: Option<&TimelineRunSourcesSnapshot>,
) -> Vec<Value> {
    project(agent_events, complete_run_sources, true)
}

/// Aggregates each settled turn's non-blank assistant segments onto its run block.
pub fn attach_turn_actions(mut blocks: Vec<Value>) -> Vec<Value> {
    fn seal(blocks: &mut [Value], run: Option<usize>, parts: &mut Vec<String>) {
        if let Some(index) = run
            && str_field(&blocks[index], "status") != Some("running")
            && !parts.is_empty()
        {
            set(&mut blocks[index], "answer", json!(parts.join("\n\n")));
        }
        parts.clear();
    }
    let mut run = None;
    let mut parts = Vec::new();
    for index in 0..blocks.len() {
        if is_type(&blocks[index], "run") {
            seal(&mut blocks, run, &mut parts);
            run = Some(index);
        } else if is_message_role(&blocks[index], "assistant") {
            let content = str_field(&blocks[index], "content").unwrap_or_default();
            if !content.trim().is_empty() {
                parts.push(content.to_string());
            }
        }
    }
    seal(&mut blocks, run, &mut parts);
    blocks
}

/// Transcript pipeline: build, drop to-dos, attach answers, fold turns, hide blanks.
pub fn build_visible_timeline_blocks(
    agent_events: &[Value],
    complete_run_sources: Option<&TimelineRunSourcesSnapshot>,
) -> Vec<Value> {
    let blocks: Vec<Value> = build_timeline_blocks(agent_events, complete_run_sources)
        .into_iter()
        .filter(|block| !is_type(block, "todos"))
        .collect();
    visible_timeline_blocks(&group_turn_work(&attach_turn_actions(blocks)))
}

/// Latest to-do snapshot for the panel pinned above the composer.
pub fn latest_todos_block(agent_events: &[Value]) -> Option<Value> {
    // Source attachment never touches to-do blocks, so it is skipped here.
    project(agent_events, None, false)
        .into_iter()
        .rev()
        .find(|block| is_type(block, "todos"))
}

/// Pinned to-dos: a non-empty checklist that is still updating or unfinished.
pub fn pinned_todos_for_rail(agent_events: &[Value]) -> Option<Value> {
    let block = latest_todos_block(agent_events)?;
    let todos = block.get("todos").and_then(Value::as_array)?;
    let finished = todos
        .iter()
        .all(|todo| str_field(todo, "status") == Some("completed"));
    if todos.is_empty() || (!is_truthy(block.get("updating")) && finished) {
        return None;
    }
    Some(block)
}
