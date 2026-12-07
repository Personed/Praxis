//! Pure structural compaction pruning decisions shared by long-session compaction.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Map, Value};

use crate::js::{is_js_whitespace, json_stringify, number_value, to_js_string, trim, truthy};
use crate::turn_token_budget::estimate_text_tokens;

pub const SAFE_DUPLICATE_PRUNE_TOOL_NAMES: [&str; 4] = ["read", "grep", "find", "ls"];
pub const DUPLICATE_RESULT_MARKER: &str =
    "[An identical later result from this read-only tool remains in this request context.]";

#[derive(Clone, Debug, PartialEq)]
pub struct DuplicatePruneResult {
    pub messages: Vec<Value>,
    pub pruned_count: usize,
    pub measured_context_bytes_removed: usize,
    pub estimated_tokens_saved: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PruneCandidateType {
    Log,
    Search,
    Read,
    ToolResult,
}

impl PruneCandidateType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Log => "log",
            Self::Search => "search",
            Self::Read => "read",
            Self::ToolResult => "tool_result",
        }
    }

    pub fn from_name(value: &str) -> Self {
        match value {
            "log" => Self::Log,
            "search" => Self::Search,
            "read" => Self::Read,
            _ => Self::ToolResult,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct PruneCandidate {
    pub id: String,
    pub candidate_type: PruneCandidateType,
    pub tool_name: Option<String>,
    pub path: Option<String>,
    pub summary: String,
    pub size_bytes: usize,
    pub estimated_tokens: usize,
    pub timestamp: f64,
    pub superseded: bool,
    pub can_prune: bool,
    pub content: String,
}

impl PruneCandidate {
    pub fn from_json(value: &Value) -> Self {
        Self {
            id: value
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            candidate_type: PruneCandidateType::from_name(
                value
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
            ),
            tool_name: value
                .get("toolName")
                .and_then(Value::as_str)
                .map(str::to_owned),
            path: value.get("path").and_then(Value::as_str).map(str::to_owned),
            summary: value
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            size_bytes: value
                .get("sizeBytes")
                .and_then(Value::as_u64)
                .unwrap_or_default() as usize,
            estimated_tokens: value
                .get("estimatedTokens")
                .and_then(Value::as_u64)
                .unwrap_or_default() as usize,
            timestamp: value
                .get("timestamp")
                .and_then(Value::as_f64)
                .unwrap_or_default(),
            superseded: value
                .get("superseded")
                .and_then(Value::as_bool)
                .unwrap_or_default(),
            can_prune: value
                .get("canPrune")
                .and_then(Value::as_bool)
                .unwrap_or_default(),
            content: value
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct PruneResult {
    pub pruned_ids: Vec<String>,
    pub saved_bytes: usize,
    pub saved_tokens: usize,
    /// JavaScript `Map` entries in insertion/pruning order.
    pub replacements: Vec<(String, String)>,
}

fn is_ascii_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn verification_evidence_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(
            r"(?i)(?-u:\b)(?:vitest|jest|pytest|test(?:s|ing)?|typecheck|type checking|lint|biome|build|built|compile|compilation|check(?:s|ed)?|checksRun|requiredCheckKinds|verification|verificationStatus|verified|verifier|qa|pass(?:ed)?|fail(?:ed|ure)?|error|exit code|exit status|assertion|coverage|checkpoint|evidence|evidenceRefs|proof|decision|completed|validated|task[_ -]?state|buildStatus|not_required|user_confirmed|pending|unknown|blocked|qa_check|harness_decision|plan_acceptance|failure_attempt|user_confirmation)(?-u:\b)",
        )
        .unwrap()
    })
}

fn contains_verification_evidence(text: &str) -> bool {
    verification_evidence_pattern().is_match(text)
}

fn contains_spill_reference(text: &str) -> bool {
    let lowercase = text.to_lowercase();
    if lowercase.contains("[large output spilled:")
        || lowercase.contains("retrieve_spilled_tool_result")
    {
        return true;
    }

    let bytes = text.as_bytes();
    let needle = b"spill_id";
    for (start, window) in bytes.windows(needle.len()).enumerate() {
        if !window.eq_ignore_ascii_case(needle) {
            continue;
        }
        if start > 0 && is_ascii_word_byte(bytes[start - 1]) {
            continue;
        }
        let mut position = start + needle.len();
        while position < bytes.len() {
            let Some(character) = text[position..].chars().next() else {
                break;
            };
            if !is_js_whitespace(character) {
                break;
            }
            position += character.len_utf8();
        }
        if bytes.get(position) == Some(&b'=') {
            return true;
        }
    }
    false
}

fn eligible_duplicate_text(
    value: &Value,
    allowed_tool_names: &HashSet<&str>,
) -> Option<(String, String)> {
    let message = value.as_object()?;
    if message.get("role").and_then(Value::as_str) != Some("toolResult")
        || message.get("isError").and_then(Value::as_bool) != Some(false)
    {
        return None;
    }
    let tool_name = message.get("toolName")?.as_str()?;
    if !allowed_tool_names.contains(tool_name) {
        return None;
    }
    let content = message.get("content")?.as_array()?;
    if content.len() != 1 {
        return None;
    }
    let block = content[0].as_object()?;
    if block.get("type").and_then(Value::as_str) != Some("text") {
        return None;
    }
    let text = block.get("text")?.as_str()?;
    if text.is_empty() || contains_verification_evidence(text) || contains_spill_reference(text) {
        return None;
    }
    Some((tool_name.to_owned(), text.to_owned()))
}

fn json_utf8_len(text: &str) -> usize {
    json_stringify(&Value::String(text.to_owned()), "").len()
}

/// Prunes only earlier byte-identical text results from the same allowlisted
/// read-only tool, preserving the tool-result envelope and all other fields.
pub fn prune_duplicate_tool_results(
    messages: &[Value],
    allowed_tool_names: Option<&[String]>,
) -> DuplicatePruneResult {
    let default_names;
    let names: &[String] = match allowed_tool_names {
        Some(names) => names,
        None => {
            default_names = SAFE_DUPLICATE_PRUNE_TOOL_NAMES
                .iter()
                .map(|name| (*name).to_owned())
                .collect::<Vec<_>>();
            &default_names
        }
    };
    let allowed: HashSet<&str> = names.iter().map(String::as_str).collect();
    let unchanged = || DuplicatePruneResult {
        messages: messages.to_vec(),
        pruned_count: 0,
        measured_context_bytes_removed: 0,
        estimated_tokens_saved: 0,
    };

    let eligible: Vec<Option<(String, String)>> = messages
        .iter()
        .map(|message| eligible_duplicate_text(message, &allowed))
        .collect();
    let mut last_index_by_tool_and_text: HashMap<&str, HashMap<&str, usize>> = HashMap::new();
    for (index, candidate) in eligible.iter().enumerate() {
        let Some((tool_name, text)) = candidate.as_ref() else {
            continue;
        };
        last_index_by_tool_and_text
            .entry(tool_name.as_str())
            .or_default()
            .insert(text.as_str(), index);
    }

    let marker_json_bytes = json_utf8_len(DUPLICATE_RESULT_MARKER);
    let mut duplicate_indexes = Vec::new();
    for (index, candidate) in eligible.iter().enumerate() {
        let Some((tool_name, text)) = candidate.as_ref() else {
            continue;
        };
        let last_index = last_index_by_tool_and_text
            .get(tool_name.as_str())
            .and_then(|by_text| by_text.get(text.as_str()))
            .copied();
        let candidate_json_bytes = json_utf8_len(text);
        if last_index.is_some_and(|last_index| last_index > index)
            && candidate_json_bytes > marker_json_bytes
        {
            duplicate_indexes.push(index);
        }
    }
    if duplicate_indexes.is_empty() {
        return unchanged();
    }

    let duplicate_count = duplicate_indexes.len();
    let mut pruned = messages.to_vec();
    let mut measured_context_bytes_removed = 0usize;
    for index in duplicate_indexes {
        let Some((_, text)) = eligible[index].as_ref() else {
            return unchanged();
        };
        let Some(message) = messages[index].as_object() else {
            return unchanged();
        };
        let Some(content) = message.get("content").and_then(Value::as_array) else {
            return unchanged();
        };
        let Some(block) = content.first().and_then(Value::as_object) else {
            return unchanged();
        };
        measured_context_bytes_removed += json_utf8_len(text) - marker_json_bytes;

        let mut replacement_block: Map<String, Value> = block.clone();
        replacement_block.insert(
            "text".to_owned(),
            Value::String(DUPLICATE_RESULT_MARKER.to_owned()),
        );
        let mut replacement_message: Map<String, Value> = message.clone();
        replacement_message.insert(
            "content".to_owned(),
            Value::Array(vec![Value::Object(replacement_block)]),
        );
        pruned[index] = Value::Object(replacement_message);
    }

    if measured_context_bytes_removed == 0 {
        return unchanged();
    }
    DuplicatePruneResult {
        messages: pruned,
        pruned_count: duplicate_count,
        measured_context_bytes_removed,
        estimated_tokens_saved: measured_context_bytes_removed / 4,
    }
}

fn raw_content_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                let Some(object) = item.as_object() else {
                    return String::new();
                };
                match object.get("text") {
                    None | Some(Value::Null) => String::new(),
                    Some(Value::String(text)) => text.clone(),
                    Some(other) => to_js_string(other),
                }
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn is_tool_originated(message: &Value) -> bool {
    let role = message.get("role").and_then(Value::as_str);
    if matches!(role, Some("tool" | "toolResult")) {
        return true;
    }
    if matches!(role, Some("user" | "system")) {
        return false;
    }
    truthy(message.get("toolName"))
}

fn capture_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| Regex::new(r#"(?i)(?:path|file|target)[:=]\s*["']?([^"'\n]+)"#).unwrap())
}

fn captured_trimmed(pattern: &Regex, text: &str) -> Option<String> {
    pattern
        .captures(text)
        .and_then(|captures| captures.get(1))
        .map(|capture| trim(capture.as_str()).to_owned())
}

/// Token estimate used by the structural pruner: JavaScript UTF-16 length / 4.
pub fn estimate_tokens(text: &str) -> usize {
    if text.is_empty() {
        0
    } else {
        estimate_text_tokens(text)
    }
}

/// Identifies tool-originated payloads eligible for tombstone pruning. Inputs
/// with missing/null timestamps use `now_ms`; fixtures pin explicit timestamps.
pub fn identify_prune_candidates(
    messages: &[Value],
    min_candidate_bytes: Option<f64>,
    never_prune_paths: &[String],
    now_ms: f64,
) -> Vec<PruneCandidate> {
    let min_bytes = min_candidate_bytes.unwrap_or(1024.0);
    let never_prune: HashSet<&str> = never_prune_paths.iter().map(String::as_str).collect();
    let mut files_touched: HashMap<String, Vec<usize>> = HashMap::new();

    for (index, message) in messages.iter().enumerate() {
        let raw_text = raw_content_text(message.get("content"));
        let tool_name = message
            .get("toolName")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if (tool_name.contains("read") || tool_name.contains("view"))
            && let Some(path) = captured_trimmed(capture_pattern(), &raw_text)
            && !path.is_empty()
        {
            files_touched.entry(path).or_default().push(index);
        }
    }

    let mut candidates = Vec::new();
    for (index, message) in messages.iter().enumerate() {
        if !is_tool_originated(message) {
            continue;
        }
        let raw_text = raw_content_text(message.get("content"));
        let size_bytes = raw_text.len();
        if (size_bytes as f64) < min_bytes {
            continue;
        }

        let tool_name = message
            .get("toolName")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let mut candidate_type = PruneCandidateType::ToolResult;
        let mut superseded = false;
        let mut path: Option<String> = None;

        if tool_name.contains("run_command")
            || tool_name.contains("terminal")
            || tool_name.contains("bash")
        {
            candidate_type = PruneCandidateType::Log;
            superseded = index + 4 < messages.len();
        } else if tool_name.contains("grep")
            || tool_name.contains("find")
            || tool_name.contains("search")
        {
            candidate_type = PruneCandidateType::Search;
            superseded = index + 4 < messages.len();
        } else if tool_name.contains("read") || tool_name.contains("view") {
            candidate_type = PruneCandidateType::Read;
            path = captured_trimmed(capture_pattern(), &raw_text);
            if path
                .as_ref()
                .is_some_and(|path| !path.is_empty() && never_prune.contains(path.as_str()))
            {
                continue;
            }
            let touches = path
                .as_ref()
                .filter(|path| !path.is_empty())
                .and_then(|path| files_touched.get(path));
            superseded = touches.is_some_and(|touches| touches.iter().any(|touch| *touch > index));
        }

        let estimated_tokens = estimate_tokens(&raw_text);
        let display_tool_name = if truthy(message.get("toolName")) {
            tool_name
        } else {
            message
                .get("role")
                .and_then(Value::as_str)
                .unwrap_or_default()
        };
        candidates.push(PruneCandidate {
            id: message
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            candidate_type,
            tool_name: (!tool_name.is_empty()).then(|| tool_name.to_owned()),
            path: path.filter(|path| !path.is_empty()),
            summary: format!(
                "{display_tool_name} ({size_bytes} bytes, ~{estimated_tokens} tokens)"
            ),
            size_bytes,
            estimated_tokens,
            timestamp: message
                .get("timestamp")
                .and_then(Value::as_f64)
                .unwrap_or(now_ms),
            superseded,
            can_prune: true,
            content: raw_text,
        });
    }
    candidates
}

fn priority_score(candidate: &PruneCandidate) -> i64 {
    let mut score = 0i64;
    if candidate.superseded {
        score += 100;
    }
    score += match candidate.candidate_type {
        PruneCandidateType::Search => 40,
        PruneCandidateType::Log => 30,
        PruneCandidateType::Read => 20,
        PruneCandidateType::ToolResult => 10,
    };
    score += (candidate.estimated_tokens / 500).min(50) as i64;
    score
}

/// Selects candidates in the production priority order until the target token
/// savings is reached. Non-positive targets disable the early break, as in TS.
pub fn prune_candidates(candidates: &[PruneCandidate], target_tokens_to_save: f64) -> PruneResult {
    let mut sorted = candidates.to_vec();
    sorted.sort_by_key(|candidate| std::cmp::Reverse(priority_score(candidate)));

    let mut pruned_ids = Vec::new();
    let mut saved_bytes = 0usize;
    let mut saved_tokens = 0usize;
    let mut replacements = Vec::new();

    for candidate in sorted {
        if saved_tokens as f64 >= target_tokens_to_save && target_tokens_to_save > 0.0 {
            break;
        }
        let tombstone = format!(
            "[Pruned superseded {} output: {}. Raw content retained in session storage.]",
            candidate.candidate_type.as_str(),
            candidate.summary
        );
        let tombstone_tokens = estimate_tokens(&tombstone);
        let net_token_savings = candidate.estimated_tokens.saturating_sub(tombstone_tokens);

        pruned_ids.push(candidate.id.clone());
        saved_bytes += candidate.size_bytes.saturating_sub(tombstone.len());
        saved_tokens += net_token_savings;
        replacements.push((candidate.id, tombstone));
    }

    PruneResult {
        pruned_ids,
        saved_bytes,
        saved_tokens,
        replacements,
    }
}

/// JSON projection in the exact property insertion order of the TS object.
pub fn prune_candidate_value(candidate: &PruneCandidate) -> Value {
    let mut object = Map::new();
    object.insert("id".to_owned(), Value::String(candidate.id.clone()));
    object.insert(
        "type".to_owned(),
        Value::String(candidate.candidate_type.as_str().to_owned()),
    );
    if let Some(tool_name) = &candidate.tool_name {
        object.insert("toolName".to_owned(), Value::String(tool_name.clone()));
    }
    if let Some(path) = &candidate.path {
        object.insert("path".to_owned(), Value::String(path.clone()));
    }
    object.insert(
        "summary".to_owned(),
        Value::String(candidate.summary.clone()),
    );
    object.insert("sizeBytes".to_owned(), Value::from(candidate.size_bytes));
    object.insert(
        "estimatedTokens".to_owned(),
        Value::from(candidate.estimated_tokens),
    );
    object.insert("timestamp".to_owned(), number_value(candidate.timestamp));
    object.insert("superseded".to_owned(), Value::Bool(candidate.superseded));
    object.insert("canPrune".to_owned(), Value::Bool(candidate.can_prune));
    object.insert(
        "content".to_owned(),
        Value::String(candidate.content.clone()),
    );
    Value::Object(object)
}
