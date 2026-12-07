//! Pure compaction policy and threshold arithmetic shared by token budgeting.

use serde_json::{Map, Value};

use crate::js::{number_value, trim};

#[derive(Clone, Debug, PartialEq)]
pub struct CompactionPolicy {
    pub model_id: String,
    pub context_window: f64,
    pub output_reserve: f64,
    pub headroom: f64,
    pub threshold_ratio: f64,
    pub target_ratio_after_prune: f64,
    pub preserve_categories: Vec<String>,
}

const EVIDENCE_ALL: &[&str] = &[
    "qa_check",
    "harness_decision",
    "plan_acceptance",
    "checkpoint",
    "failure_attempt",
    "user_confirmation",
];

const EVIDENCE_WITHOUT_FAILURE: &[&str] = &[
    "qa_check",
    "harness_decision",
    "plan_acceptance",
    "checkpoint",
    "user_confirmation",
];

const EVIDENCE_CORE: &[&str] = &[
    "qa_check",
    "harness_decision",
    "plan_acceptance",
    "checkpoint",
];

fn policy(
    model_id: &str,
    context_window: f64,
    output_reserve: f64,
    headroom: f64,
    threshold_ratio: f64,
    target_ratio_after_prune: f64,
    preserve_categories: &[&'static str],
) -> CompactionPolicy {
    CompactionPolicy {
        model_id: model_id.to_owned(),
        context_window,
        output_reserve,
        headroom,
        threshold_ratio,
        target_ratio_after_prune,
        preserve_categories: preserve_categories
            .iter()
            .map(|category| (*category).to_owned())
            .collect(),
    }
}

fn opus_policy() -> CompactionPolicy {
    policy(
        "claude-opus-5",
        200_000.0,
        16_000.0,
        20_000.0,
        0.85,
        0.65,
        EVIDENCE_ALL,
    )
}

fn sonnet_policy() -> CompactionPolicy {
    policy(
        "claude-sonnet-4-5",
        200_000.0,
        8_000.0,
        15_000.0,
        0.8,
        0.65,
        EVIDENCE_ALL,
    )
}

fn haiku_policy() -> CompactionPolicy {
    policy(
        "claude-haiku-4-5",
        200_000.0,
        8_000.0,
        15_000.0,
        0.78,
        0.6,
        EVIDENCE_CORE,
    )
}

fn gpt4o_policy() -> CompactionPolicy {
    policy(
        "gpt-4o",
        128_000.0,
        8_000.0,
        12_000.0,
        0.8,
        0.65,
        EVIDENCE_WITHOUT_FAILURE,
    )
}

fn deepseek_policy() -> CompactionPolicy {
    policy(
        "deepseek-chat",
        64_000.0,
        8_000.0,
        8_000.0,
        0.75,
        0.6,
        EVIDENCE_CORE,
    )
}

fn fallback_policy() -> CompactionPolicy {
    policy(
        "default-fallback",
        128_000.0,
        8_000.0,
        12_000.0,
        0.8,
        0.65,
        EVIDENCE_WITHOUT_FAILURE,
    )
}

fn default_policy_entries() -> [(&'static str, CompactionPolicy); 5] {
    [
        ("claude-opus-5", opus_policy()),
        ("claude-sonnet-4-5", sonnet_policy()),
        ("claude-haiku-4-5", haiku_policy()),
        ("gpt-4o", gpt4o_policy()),
        ("deepseek-chat", deepseek_policy()),
    ]
}

fn declared_window(context_window: Option<f64>) -> Option<f64> {
    context_window.and_then(|window| {
        (window.is_finite() && window > 0.0 && window < 10_000_000.0).then(|| window.floor())
    })
}

fn with_declared_window(
    mut policy: CompactionPolicy,
    declared_window: Option<f64>,
) -> CompactionPolicy {
    if let Some(window) = declared_window
        && window != policy.context_window
    {
        policy.context_window = window;
    }
    policy
}

/// Resolves the compaction policy with the same exact/prefix fallback order as
/// the TypeScript runtime. The returned `model_id` preserves the caller's
/// original spelling and whitespace.
pub fn get_compaction_policy(
    model_id: Option<&str>,
    context_window: Option<f64>,
) -> CompactionPolicy {
    let declared_window = declared_window(context_window);
    let Some(model_id) = model_id.filter(|model_id| !model_id.is_empty()) else {
        return with_declared_window(fallback_policy(), declared_window);
    };

    let normalized = trim(&model_id.to_lowercase()).to_owned();
    for (key, policy) in default_policy_entries() {
        if normalized == key {
            return with_declared_window(
                CompactionPolicy {
                    model_id: model_id.to_owned(),
                    ..policy
                },
                declared_window,
            );
        }
    }

    for (key, policy) in default_policy_entries() {
        if normalized.contains(key) || key.contains(&normalized) {
            return with_declared_window(
                CompactionPolicy {
                    model_id: model_id.to_owned(),
                    ..policy
                },
                declared_window,
            );
        }
    }

    with_declared_window(
        CompactionPolicy {
            model_id: model_id.to_owned(),
            ..fallback_policy()
        },
        declared_window,
    )
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CompactionMetrics {
    pub effective_capacity: f64,
    pub trigger_threshold_tokens: f64,
    pub target_tokens_after_prune: f64,
    pub tokens_to_prune: f64,
    pub is_over_threshold: bool,
    pub remaining_headroom: f64,
}

/// Calculates current token thresholds and headroom using JavaScript `Math`
/// semantics for the finite inputs used by production.
pub fn calculate_compaction_metrics(
    policy: &CompactionPolicy,
    current_tokens: f64,
) -> CompactionMetrics {
    let effective_capacity = (policy.context_window - policy.output_reserve).max(0.0);
    let trigger_threshold_tokens = (effective_capacity * policy.threshold_ratio).floor();
    let target_tokens_after_prune = (effective_capacity * policy.target_ratio_after_prune).floor();
    let is_over_threshold = current_tokens >= trigger_threshold_tokens;
    let tokens_to_prune = if is_over_threshold {
        (current_tokens - target_tokens_after_prune).max(0.0)
    } else {
        0.0
    };
    let remaining_headroom = (effective_capacity - current_tokens).max(0.0);
    CompactionMetrics {
        effective_capacity,
        trigger_threshold_tokens,
        target_tokens_after_prune,
        tokens_to_prune,
        is_over_threshold,
        remaining_headroom,
    }
}

pub fn compaction_policy_value(policy: &CompactionPolicy) -> Value {
    let mut out = Map::new();
    out.insert("modelId".to_owned(), Value::String(policy.model_id.clone()));
    out.insert(
        "contextWindow".to_owned(),
        number_value(policy.context_window),
    );
    out.insert(
        "outputReserve".to_owned(),
        number_value(policy.output_reserve),
    );
    out.insert("headroom".to_owned(), number_value(policy.headroom));
    out.insert(
        "thresholdRatio".to_owned(),
        number_value(policy.threshold_ratio),
    );
    out.insert(
        "targetRatioAfterPrune".to_owned(),
        number_value(policy.target_ratio_after_prune),
    );
    out.insert(
        "preserveCategories".to_owned(),
        Value::Array(
            policy
                .preserve_categories
                .iter()
                .map(|category| Value::String(category.clone()))
                .collect(),
        ),
    );
    Value::Object(out)
}

pub fn compaction_metrics_value(metrics: &CompactionMetrics) -> Value {
    let mut out = Map::new();
    out.insert(
        "effectiveCapacity".to_owned(),
        number_value(metrics.effective_capacity),
    );
    out.insert(
        "triggerThresholdTokens".to_owned(),
        number_value(metrics.trigger_threshold_tokens),
    );
    out.insert(
        "targetTokensAfterPrune".to_owned(),
        number_value(metrics.target_tokens_after_prune),
    );
    out.insert(
        "tokensToPrune".to_owned(),
        number_value(metrics.tokens_to_prune),
    );
    out.insert(
        "isOverThreshold".to_owned(),
        Value::Bool(metrics.is_over_threshold),
    );
    out.insert(
        "remainingHeadroom".to_owned(),
        number_value(metrics.remaining_headroom),
    );
    Value::Object(out)
}
