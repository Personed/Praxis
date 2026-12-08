//! Pure repeat-guard, hypothesis-loop, and failure-loop decisions.

use std::cmp::Ordering;
use std::collections::HashSet;

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::js::{json_stringify, number_to_string};

#[derive(Clone, Debug, PartialEq)]
pub enum JsArgValue {
    Undefined,
    Circular,
    Null,
    Bool(bool),
    Number(f64),
    BigInt(String),
    String(String),
    Array(Vec<JsArgValue>),
    Object(Vec<(String, JsArgValue)>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct RepeatGuardConfig {
    pub tool_repeat_window_ms: f64,
    pub tool_repeat_threshold: f64,
    pub hypothesis_repeat_ratio: f64,
    pub max_failure_attempts: f64,
    pub max_tracked_invocations: f64,
    pub whitelisted_tools: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct RepeatGuardConfigOverrides {
    pub tool_repeat_window_ms: Option<f64>,
    pub tool_repeat_threshold: Option<f64>,
    pub hypothesis_repeat_ratio: Option<f64>,
    pub max_failure_attempts: Option<f64>,
    pub max_tracked_invocations: Option<f64>,
    pub whitelisted_tools: Option<Vec<String>>,
}

pub const DEFAULT_WHITELISTED_TOOLS: [&str; 8] = [
    "read",
    "grep",
    "find",
    "ls",
    "retrieve_spilled_tool_result",
    "web_fetch",
    "terminal_read",
    "fast_codebase",
];

pub fn repeat_guard_config(overrides: &RepeatGuardConfigOverrides) -> RepeatGuardConfig {
    RepeatGuardConfig {
        tool_repeat_window_ms: overrides.tool_repeat_window_ms.unwrap_or(300_000.0),
        tool_repeat_threshold: overrides.tool_repeat_threshold.unwrap_or(3.0),
        hypothesis_repeat_ratio: overrides.hypothesis_repeat_ratio.unwrap_or(0.5),
        max_failure_attempts: overrides.max_failure_attempts.unwrap_or(5.0),
        max_tracked_invocations: overrides.max_tracked_invocations.unwrap_or(200.0),
        whitelisted_tools: overrides.whitelisted_tools.clone().unwrap_or_else(|| {
            DEFAULT_WHITELISTED_TOOLS
                .iter()
                .map(|tool| (*tool).to_owned())
                .collect()
        }),
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ToolInvocation {
    pub session_id: Option<String>,
    pub run_id: Option<String>,
    pub tool_name: String,
    pub args_fingerprint: String,
    pub timestamp: f64,
    pub tool_call_id: Option<String>,
    pub outcome: Option<String>,
    pub result_fingerprint: Option<String>,
    pub progress_fingerprint: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RepeatPattern {
    pub tool_name: String,
    pub count: f64,
    pub window_ms: f64,
    pub identical: bool,
    pub args_fingerprint: Option<String>,
    pub reasons: Vec<String>,
    pub pattern_kind: Option<String>,
}

fn utf16_units_cmp(left: &str, right: &str) -> Ordering {
    left.encode_utf16().cmp(right.encode_utf16())
}

fn quote_js_string(text: &str) -> String {
    json_stringify(&Value::String(text.to_owned()), "")
}

fn stable_serialize(value: &JsArgValue) -> String {
    match value {
        JsArgValue::Undefined => "\"$undefined\"".to_owned(),
        JsArgValue::Circular => "\"$circular\"".to_owned(),
        JsArgValue::Null => "null".to_owned(),
        JsArgValue::Bool(flag) => flag.to_string(),
        JsArgValue::Number(number) if !number.is_finite() => {
            format!(
                "{{\"$number\":{}}}",
                quote_js_string(&number_to_string(*number))
            )
        }
        JsArgValue::Number(number) => number_to_string(*number),
        JsArgValue::BigInt(number) => {
            format!("{{\"$bigint\":{}}}", quote_js_string(number))
        }
        JsArgValue::String(text) => quote_js_string(text),
        JsArgValue::Array(items) => {
            let serialized = items
                .iter()
                .map(stable_serialize)
                .collect::<Vec<_>>()
                .join(",");
            format!("[{serialized}]")
        }
        JsArgValue::Object(entries) => {
            let mut entries = entries.iter().collect::<Vec<_>>();
            entries.sort_by(|(left, _), (right, _)| utf16_units_cmp(left, right));
            let serialized = entries
                .into_iter()
                .map(|(key, item)| format!("{}:{}", quote_js_string(key), stable_serialize(item)))
                .collect::<Vec<_>>()
                .join(",");
            format!("{{{serialized}}}")
        }
    }
}

fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}

/// Stable deterministic 16-character tool-argument fingerprint.
pub fn fingerprint_tool_args(args: &JsArgValue) -> String {
    if matches!(args, JsArgValue::Undefined | JsArgValue::Null) {
        return "empty".to_owned();
    }
    sha256_hex(&stable_serialize(args))[..16].to_owned()
}

fn js_round(value: f64) -> f64 {
    if value.is_nan() || value.is_infinite() || value == 0.0 {
        return value;
    }
    if (-0.5..0.0).contains(&value) {
        return -0.0;
    }
    (value + 0.5).floor()
}

fn duration_seconds(window_ms: f64) -> String {
    number_to_string(js_round(window_ms / 1000.0))
}

fn insertion_grouped_invocations(
    invocations: &[ToolInvocation],
) -> Vec<(String, Vec<ToolInvocation>)> {
    let mut groups: Vec<(String, Vec<ToolInvocation>)> = Vec::new();
    for invocation in invocations {
        if let Some((_, entries)) = groups
            .iter_mut()
            .find(|(tool_name, _)| *tool_name == invocation.tool_name)
        {
            entries.push(invocation.clone());
        } else {
            groups.push((invocation.tool_name.clone(), vec![invocation.clone()]));
        }
    }
    groups
}

/// Sliding-window repeat patterns exactly like `detectRepeatTools`.
pub fn detect_repeat_tools(
    invocations: &[ToolInvocation],
    config: &RepeatGuardConfig,
    now: f64,
) -> Vec<RepeatPattern> {
    let window_ms = config.tool_repeat_window_ms;
    let threshold = config.tool_repeat_threshold;
    let whitelist: HashSet<_> = config.whitelisted_tools.iter().collect();

    let recent: Vec<_> = invocations
        .iter()
        .filter(|invocation| now - invocation.timestamp <= window_ms)
        .cloned()
        .collect();
    if (recent.len() as f64) < threshold {
        return Vec::new();
    }

    let mut patterns = Vec::new();
    for (tool_name, invocations) in insertion_grouped_invocations(&recent) {
        if (invocations.len() as f64) < threshold {
            continue;
        }

        let mut fingerprints: Vec<(String, f64)> = Vec::new();
        for invocation in &invocations {
            if let Some((_, count)) = fingerprints
                .iter_mut()
                .find(|(fingerprint, _)| *fingerprint == invocation.args_fingerprint)
            {
                *count += 1.0;
            } else {
                fingerprints.push((invocation.args_fingerprint.clone(), 1.0));
            }
        }

        let mut max_identical_count = 0.0;
        let mut repeating_fingerprint: Option<String> = None;
        for (fingerprint, count) in fingerprints {
            if count > max_identical_count {
                max_identical_count = count;
                repeating_fingerprint = Some(fingerprint);
            }
        }

        let is_identical = max_identical_count >= threshold;
        if whitelist.contains(&tool_name)
            && (!is_identical || max_identical_count < threshold * 2.0)
        {
            continue;
        }

        if is_identical {
            patterns.push(RepeatPattern {
                tool_name: tool_name.clone(),
                count: max_identical_count,
                window_ms,
                identical: true,
                args_fingerprint: repeating_fingerprint
                    .filter(|fingerprint| !fingerprint.is_empty()),
                reasons: vec![
                    format!("identical_tool_call_loop:{tool_name}"),
                    format!(
                        "called_{}_times_in_{}s",
                        number_to_string(max_identical_count),
                        duration_seconds(window_ms)
                    ),
                ],
                pattern_kind: None,
            });
        } else if (invocations.len() as f64) >= threshold + 2.0 && !whitelist.contains(&tool_name) {
            patterns.push(RepeatPattern {
                tool_name: tool_name.clone(),
                count: invocations.len() as f64,
                window_ms,
                identical: false,
                args_fingerprint: None,
                reasons: vec![
                    format!("high_frequency_tool_churn:{tool_name}"),
                    format!(
                        "called_{}_times_in_{}s",
                        number_to_string(invocations.len() as f64),
                        duration_seconds(window_ms)
                    ),
                ],
                pattern_kind: None,
            });
        }
    }
    patterns
}

fn invocation_key(invocation: &ToolInvocation) -> String {
    format!("{}\0{}", invocation.tool_name, invocation.args_fingerprint)
}

fn js_slice_start(length: usize, start: f64) -> usize {
    if start.is_nan() {
        return 0;
    }
    let start = start.trunc();
    if start < 0.0 {
        (length as f64 + start).max(0.0) as usize
    } else {
        start.min(length as f64) as usize
    }
}

fn slice_tail(entries: &[ToolInvocation], count: f64) -> Vec<ToolInvocation> {
    let start = js_slice_start(entries.len(), -count);
    entries[start..].to_vec()
}

fn slice_head(entries: &[ToolInvocation], count: f64) -> Vec<ToolInvocation> {
    let length = entries.len();
    if count.is_nan() {
        return Vec::new();
    }
    let count = count.trunc();
    let end = if count < 0.0 {
        (length as f64 + count).max(0.0) as usize
    } else {
        (count as usize).min(length)
    };
    entries[..end].to_vec()
}

fn validate_alternating_cycle(
    entries: &[ToolInvocation],
    tool_name: &str,
    args_fingerprint: &str,
) -> bool {
    let Some(first) = entries.first() else {
        return false;
    };
    let Some(second) = entries.get(1) else {
        return false;
    };
    let first_key = invocation_key(first);
    let second_key = invocation_key(second);
    if first_key == second_key {
        return false;
    }
    if !entries.iter().enumerate().all(|(index, invocation)| {
        invocation_key(invocation)
            == *if index % 2 == 0 {
                &first_key
            } else {
                &second_key
            }
    }) {
        return false;
    }
    format!("{tool_name}\0{args_fingerprint}") == first_key
}

fn unique_in_order(values: impl Iterator<Item = String>) -> Vec<String> {
    let mut unique = Vec::new();
    for value in values {
        if !unique.contains(&value) {
            unique.push(value);
        }
    }
    unique
}

fn detect_alternating_unproductive_cycle(
    recent: &[ToolInvocation],
    tool_name: &str,
    args_fingerprint: &str,
    config: &RepeatGuardConfig,
) -> Option<RepeatPattern> {
    if recent.len() < 2 {
        return None;
    }
    let strict_required_history = (config.tool_repeat_threshold - 1.0) * 2.0;
    if strict_required_history < 4.0 || (recent.len() as f64) < strict_required_history {
        return None;
    }
    let mut evidence = slice_tail(recent, strict_required_history);
    if !validate_alternating_cycle(&evidence, tool_name, args_fingerprint) {
        return None;
    }

    let whitelist: HashSet<_> = config.whitelisted_tools.iter().collect();
    let side_names = unique_in_order(evidence.iter().map(|entry| entry.tool_name.clone()));
    let has_unwhitelisted_side = side_names
        .iter()
        .any(|cycle_tool_name| !whitelist.contains(cycle_tool_name));
    let effective_threshold = if has_unwhitelisted_side {
        config.tool_repeat_threshold
    } else {
        config.tool_repeat_threshold * 2.0
    };
    let required_history = (effective_threshold - 1.0) * 2.0;
    if (recent.len() as f64) < required_history {
        return None;
    }
    evidence = slice_tail(recent, required_history);
    if !validate_alternating_cycle(&evidence, tool_name, args_fingerprint) {
        return None;
    }

    let same_task_progress = evidence
        .iter()
        .all(|entry| entry.progress_fingerprint.is_some())
        && evidence
            .iter()
            .filter_map(|entry| entry.progress_fingerprint.clone())
            .collect::<HashSet<_>>()
            .len()
            == 1;
    if !same_task_progress {
        return None;
    }

    let repeated_failures = evidence
        .iter()
        .all(|entry| entry.outcome.as_deref() == Some("failed"));
    let mut missing_result = false;
    let mut result_sets: Vec<(String, HashSet<String>)> = Vec::new();
    for invocation in &evidence {
        let Some(result) = invocation.result_fingerprint.clone() else {
            missing_result = true;
            break;
        };
        let key = invocation_key(invocation);
        if let Some((_, results)) = result_sets
            .iter_mut()
            .find(|(existing, _)| *existing == key)
        {
            results.insert(result);
        } else {
            result_sets.push((key, HashSet::from([result])));
        }
    }
    let same_observable_result_by_side =
        !missing_result && result_sets.iter().all(|(_, results)| results.len() == 1);
    if !repeated_failures && !same_observable_result_by_side {
        return None;
    }

    let sides = unique_in_order(evidence.iter().map(|entry| entry.tool_name.clone()));
    Some(RepeatPattern {
        tool_name: tool_name.to_owned(),
        count: evidence.len() as f64,
        window_ms: config.tool_repeat_window_ms,
        identical: false,
        args_fingerprint: Some(args_fingerprint.to_owned()),
        reasons: vec![
            format!("alternating_tool_call_cycle:{}", sides.join("/")),
            if repeated_failures {
                "repeated_tool_failures".to_owned()
            } else {
                "no_result_or_task_progress".to_owned()
            },
            format!(
                "called_{}_times_in_{}s",
                number_to_string(evidence.len() as f64),
                duration_seconds(config.tool_repeat_window_ms)
            ),
        ],
        pattern_kind: Some("alternating".to_owned()),
    })
}

/// Unproductive identical or alternating repeat detection exactly like
/// `detectUnproductiveToolRepeat`.
pub fn detect_unproductive_tool_repeat(
    invocations: &[ToolInvocation],
    tool_name: &str,
    args: &JsArgValue,
    config: &RepeatGuardConfig,
    now: f64,
) -> Option<RepeatPattern> {
    let args_fingerprint = fingerprint_tool_args(args);
    let recent: Vec<_> = invocations
        .iter()
        .filter(|invocation| {
            invocation.outcome.as_deref() != Some("cancelled")
                && now - invocation.timestamp <= config.tool_repeat_window_ms
        })
        .cloned()
        .collect();
    let mut streak = Vec::new();
    for invocation in recent.iter().rev() {
        if invocation.tool_name != tool_name || invocation.args_fingerprint != args_fingerprint {
            break;
        }
        streak.push(invocation.clone());
    }

    let whitelist: HashSet<_> = config.whitelisted_tools.iter().collect();
    let threshold = config.tool_repeat_threshold
        * if whitelist.contains(&tool_name.to_owned()) {
            2.0
        } else {
            1.0
        };
    if (streak.len() as f64) >= config.tool_repeat_threshold && (streak.len() as f64) >= threshold {
        let evidence = slice_head(&streak, config.tool_repeat_threshold);
        let repeated_failures = evidence
            .iter()
            .all(|entry| entry.outcome.as_deref() == Some("failed"));
        let same_observable_result = evidence
            .iter()
            .all(|entry| entry.result_fingerprint.is_some())
            && evidence
                .iter()
                .filter_map(|entry| entry.result_fingerprint.clone())
                .collect::<HashSet<_>>()
                .len()
                == 1;
        let same_task_progress = evidence
            .iter()
            .all(|entry| entry.progress_fingerprint.is_some())
            && evidence
                .iter()
                .filter_map(|entry| entry.progress_fingerprint.clone())
                .collect::<HashSet<_>>()
                .len()
                == 1;
        if same_task_progress && (repeated_failures || same_observable_result) {
            return Some(RepeatPattern {
                tool_name: tool_name.to_owned(),
                count: streak.len() as f64,
                window_ms: config.tool_repeat_window_ms,
                identical: true,
                args_fingerprint: Some(args_fingerprint),
                reasons: vec![
                    format!("identical_tool_call_loop:{tool_name}"),
                    if repeated_failures {
                        "repeated_tool_failures".to_owned()
                    } else {
                        "no_result_or_task_progress".to_owned()
                    },
                    format!(
                        "called_{}_times_in_{}s",
                        number_to_string(streak.len() as f64),
                        duration_seconds(config.tool_repeat_window_ms)
                    ),
                ],
                pattern_kind: Some("identical".to_owned()),
            });
        }
    }

    detect_alternating_unproductive_cycle(&recent, tool_name, &args_fingerprint, config)
}

#[derive(Clone, Debug, PartialEq)]
pub struct FailureAttempt {
    pub strategy_code: String,
    pub hypothesis_code: Option<String>,
    pub revision: Option<String>,
    pub status: String,
}

pub fn failure_attempt_signature(attempt: &FailureAttempt) -> String {
    let mut object = Map::new();
    object.insert(
        "strategyCode".to_owned(),
        Value::String(attempt.strategy_code.clone()),
    );
    object.insert(
        "hypothesisCode".to_owned(),
        attempt
            .hypothesis_code
            .as_ref()
            .map_or(Value::Null, |value| Value::String(value.clone())),
    );
    object.insert(
        "revision".to_owned(),
        attempt
            .revision
            .as_ref()
            .map_or(Value::Null, |value| Value::String(value.clone())),
    );
    sha256_hex(&json_stringify(&Value::Object(object), ""))
}

#[derive(Clone, Debug, PartialEq)]
pub struct DominantSignature {
    pub signature: String,
    pub count: f64,
    pub strategy_code: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct HypothesisRepeatAnalysis {
    pub is_repeating: bool,
    pub total_attempts: f64,
    pub unique_signatures: f64,
    pub ratio: f64,
    pub dominant_signatures: Vec<DominantSignature>,
    pub reasons: Vec<String>,
}

pub fn detect_repeat_hypothesis(
    attempts: &[FailureAttempt],
    config: &RepeatGuardConfig,
) -> HypothesisRepeatAnalysis {
    let relevant: Vec<_> = attempts
        .iter()
        .filter(|attempt| attempt.status == "failed" || attempt.status == "discarded")
        .collect();
    if relevant.len() < 2 {
        return HypothesisRepeatAnalysis {
            is_repeating: false,
            total_attempts: relevant.len() as f64,
            unique_signatures: relevant.len() as f64,
            ratio: 1.0,
            dominant_signatures: Vec::new(),
            reasons: Vec::new(),
        };
    }

    let mut signature_counts: Vec<(String, f64, String)> = Vec::new();
    for attempt in &relevant {
        let signature = failure_attempt_signature(attempt);
        if let Some((_, count, _)) = signature_counts
            .iter_mut()
            .find(|(existing, _, _)| *existing == signature)
        {
            *count += 1.0;
        } else {
            signature_counts.push((signature, 1.0, attempt.strategy_code.clone()));
        }
    }

    let unique_signatures = signature_counts.len() as f64;
    let total = relevant.len() as f64;
    let ratio = unique_signatures / total;
    let is_repeating = ratio <= config.hypothesis_repeat_ratio;
    let mut dominant_entries: Vec<_> = signature_counts
        .into_iter()
        .filter(|(_, count, _)| *count >= 2.0)
        .collect();
    dominant_entries.sort_by(|left, right| {
        let delta = right.1 - left.1;
        if delta < 0.0 {
            Ordering::Less
        } else if delta > 0.0 {
            Ordering::Greater
        } else {
            Ordering::Equal
        }
    });
    let dominant_signatures: Vec<_> = dominant_entries
        .into_iter()
        .map(|(signature, count, strategy_code)| DominantSignature {
            signature,
            count,
            strategy_code,
        })
        .collect();

    let mut reasons = Vec::new();
    if is_repeating {
        reasons.push(format!(
            "low_hypothesis_diversity:{}%_unique",
            number_to_string(js_round(ratio * 100.0))
        ));
        reasons.push(format!(
            "attempts_{}_with_{}_signatures",
            number_to_string(total),
            number_to_string(unique_signatures)
        ));
        for dominant in &dominant_signatures {
            reasons.push(format!(
                "stuck_strategy:{}:{}_times",
                dominant.strategy_code,
                number_to_string(dominant.count)
            ));
        }
    }

    HypothesisRepeatAnalysis {
        is_repeating,
        total_attempts: total,
        unique_signatures,
        ratio,
        dominant_signatures,
        reasons,
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum FailureLoopAction {
    ChangeStrategy {
        suggestion: String,
        reason_codes: Vec<String>,
    },
    Delegate {
        role: String,
        task: String,
        reason_codes: Vec<String>,
    },
    ConsultOracle {
        reason: String,
        reason_codes: Vec<String>,
    },
    CircuitBreak {
        reason: String,
        reason_codes: Vec<String>,
    },
}

pub fn detect_failure_loop(
    attempts: &[FailureAttempt],
    repeat_tools: &[RepeatPattern],
    hypothesis_analysis: Option<HypothesisRepeatAnalysis>,
    config: &RepeatGuardConfig,
) -> Option<FailureLoopAction> {
    let failed_attempts: Vec<_> = attempts
        .iter()
        .filter(|attempt| attempt.status == "failed" || attempt.status == "discarded")
        .collect();
    let hypothesis =
        hypothesis_analysis.unwrap_or_else(|| detect_repeat_hypothesis(attempts, config));

    if (failed_attempts.len() as f64) >= config.max_failure_attempts {
        return Some(FailureLoopAction::CircuitBreak {
            reason: format!(
                "Circuit breaker tripped: exceeded maximum failed attempts ({}/{})",
                number_to_string(failed_attempts.len() as f64),
                number_to_string(config.max_failure_attempts)
            ),
            reason_codes: [
                vec![
                    "circuit_breaker_max_failures".to_owned(),
                    format!(
                        "failures_{}",
                        number_to_string(failed_attempts.len() as f64)
                    ),
                ],
                hypothesis.reasons.clone(),
            ]
            .concat(),
        });
    }

    let identical_tool = repeat_tools
        .iter()
        .find(|pattern| pattern.identical && pattern.count >= config.tool_repeat_threshold);
    if let Some(identical_tool) = identical_tool {
        let is_bash = identical_tool.tool_name.starts_with("bash")
            || identical_tool.tool_name.contains("terminal");
        let is_search = identical_tool.tool_name.contains("grep")
            || identical_tool.tool_name.contains("search")
            || identical_tool.tool_name.contains("find");
        if is_bash {
            return Some(FailureLoopAction::Delegate {
                role: "debugger".to_owned(),
                task: format!(
                    "Investigate repetitive bash execution failure with tool {}",
                    identical_tool.tool_name
                ),
                reason_codes: [
                    vec![
                        "tool_loop_detected".to_owned(),
                        format!("identical_tool:{}", identical_tool.tool_name),
                    ],
                    identical_tool.reasons.clone(),
                ]
                .concat(),
            });
        }
        if is_search {
            return Some(FailureLoopAction::Delegate {
                role: "explore".to_owned(),
                task: format!(
                    "Conduct structured exploration to unblock redundant searches with tool {}",
                    identical_tool.tool_name
                ),
                reason_codes: [
                    vec![
                        "tool_loop_detected".to_owned(),
                        format!("redundant_search:{}", identical_tool.tool_name),
                    ],
                    identical_tool.reasons.clone(),
                ]
                .concat(),
            });
        }
        if failed_attempts.len() >= 2 {
            return Some(FailureLoopAction::ConsultOracle {
                reason: format!(
                    "Repeated tool execution loop with {} and multiple failures",
                    identical_tool.tool_name
                ),
                reason_codes: [
                    vec![
                        "tool_loop_consult_oracle".to_owned(),
                        format!("identical_tool:{}", identical_tool.tool_name),
                    ],
                    identical_tool.reasons.clone(),
                ]
                .concat(),
            });
        }
        return Some(FailureLoopAction::ChangeStrategy {
            suggestion: format!(
                "Avoid repeating identical invocation of {}; alter inputs or approach",
                identical_tool.tool_name
            ),
            reason_codes: [
                vec![
                    "tool_loop_change_strategy".to_owned(),
                    format!("identical_tool:{}", identical_tool.tool_name),
                ],
                identical_tool.reasons.clone(),
            ]
            .concat(),
        });
    }

    if hypothesis.is_repeating && failed_attempts.len() >= 2 {
        return Some(FailureLoopAction::ChangeStrategy {
            suggestion: "Low hypothesis diversity: agent is repeating previously failed strategies. Switch to an alternative hypothesis or architecture review.".to_owned(),
            reason_codes: [
                vec!["hypothesis_loop_detected".to_owned()],
                hypothesis.reasons.clone(),
            ]
            .concat(),
        });
    }

    let churn_tool = repeat_tools
        .iter()
        .find(|pattern| !pattern.identical && pattern.count >= config.tool_repeat_threshold + 2.0);
    if let Some(churn_tool) = churn_tool
        && failed_attempts.len() >= 2
    {
        return Some(FailureLoopAction::ChangeStrategy {
            suggestion: format!(
                "High-frequency churn on {} without progressing verification. Refine step scope or inspect environment.",
                churn_tool.tool_name
            ),
            reason_codes: [
                vec![
                    "high_frequency_churn_loop".to_owned(),
                    format!("tool_churn:{}", churn_tool.tool_name),
                ],
                churn_tool.reasons.clone(),
            ]
            .concat(),
        });
    }

    None
}
