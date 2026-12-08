//! Pure uncertainty-reducing context scoring and budgeted selection.

use std::cmp::Ordering;
use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq)]
pub struct ContextUncertaintyCandidate {
    pub id: String,
    pub source_id: String,
    pub trust: String,
    pub estimated_tokens: f64,
    pub addresses_criterion_ids: Vec<String>,
    pub addresses_open_question_ids: Vec<String>,
    pub freshness_score: f64,
    pub relevance_score: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ContextUncertaintyScore {
    pub id: String,
    pub source_id: String,
    pub score: f64,
    pub expected_uncertainty_reduction: f64,
    pub reasons: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ScoreContextCandidatesInput {
    pub candidates: Vec<ContextUncertaintyCandidate>,
    pub unresolved_criterion_ids: Vec<String>,
    pub open_question_ids: Vec<String>,
    pub token_budget: Option<f64>,
    pub limit: Option<f64>,
}

pub type ContextIdComparator<'a> = &'a dyn Fn(&str, &str) -> Ordering;

const DEFAULT_TOKEN_BUDGET: f64 = 1200.0;
const DEFAULT_LIMIT: f64 = 24.0;

fn trust_weight(trust: &str) -> f64 {
    match trust {
        "plan" => 14.0,
        "local-memory" => 12.0,
        "code-map" => 10.0,
        "git" => 9.0,
        "docs" => 7.0,
        "external-reference" => 2.0,
        _ => 0.0,
    }
}

/// JavaScript `Math.min`: NaN propagates and `-0` wins over `+0`.
fn js_min(left: f64, right: f64) -> f64 {
    if left.is_nan() || right.is_nan() {
        return f64::NAN;
    }
    if left == right {
        if left == 0.0 && (left.is_sign_negative() || right.is_sign_negative()) {
            return -0.0;
        }
        return left;
    }
    if left < right { left } else { right }
}

/// JavaScript `Math.max`: NaN propagates and `+0` wins over `-0`.
fn js_max(left: f64, right: f64) -> f64 {
    if left.is_nan() || right.is_nan() {
        return f64::NAN;
    }
    if left == right {
        if left == 0.0 && (left.is_sign_positive() || right.is_sign_positive()) {
            return 0.0;
        }
        return left;
    }
    if left > right { left } else { right }
}

fn slice_end(length: usize, end: f64) -> usize {
    if end.is_nan() {
        return 0;
    }
    let truncated = end.trunc();
    if truncated < 0.0 {
        (length as f64 + truncated).max(0.0) as usize
    } else {
        truncated.min(length as f64) as usize
    }
}

/// Scores candidates exactly like `scoreContextCandidates` in
/// `harness/context-engine.ts`. JavaScript's implementation-dependent default
/// `localeCompare` collation is injected so activation can use the validated
/// runtime collator rather than guessing it.
pub fn score_context_candidates(
    input: &ScoreContextCandidatesInput,
    compare_ids: ContextIdComparator<'_>,
) -> Vec<ContextUncertaintyScore> {
    let budget = js_min(
        js_max(input.token_budget.unwrap_or(DEFAULT_TOKEN_BUDGET), 64.0),
        4096.0,
    );
    let limit = js_min(js_max(input.limit.unwrap_or(DEFAULT_LIMIT), 1.0), 80.0);
    let mut scored = Vec::new();

    for candidate in &input.candidates {
        let criterion_hits = candidate
            .addresses_criterion_ids
            .iter()
            .filter(|id| input.unresolved_criterion_ids.contains(*id))
            .count() as f64;
        let question_hits = candidate
            .addresses_open_question_ids
            .iter()
            .filter(|id| input.open_question_ids.contains(*id))
            .count() as f64;
        let unknown_coverage = criterion_hits * 18.0 + question_hits * 16.0;
        let trust = trust_weight(&candidate.trust);
        let freshness = js_max(0.0, js_min(1.0, candidate.freshness_score)) * 10.0;
        let relevance = js_max(0.0, js_min(1.0, candidate.relevance_score)) * 12.0;
        let token_penalty = if candidate.estimated_tokens <= 0.0 {
            8.0
        } else {
            js_min(14.0, (candidate.estimated_tokens / budget) * 20.0)
        };
        let expected_uncertainty_reduction = js_max(
            0.0,
            unknown_coverage + trust * 0.35 + freshness * 0.25 + relevance * 0.3 - token_penalty,
        );
        let score = expected_uncertainty_reduction
            + if criterion_hits > 0.0 || question_hits > 0.0 {
                6.0
            } else {
                -4.0
            }
            + if candidate.trust == "external-reference" && unknown_coverage == 0.0 {
                -8.0
            } else {
                0.0
            };

        let mut reasons = Vec::new();
        if criterion_hits > 0.0 {
            reasons.push("covers_unresolved_criteria".to_owned());
        }
        if question_hits > 0.0 {
            reasons.push("covers_open_questions".to_owned());
        }
        if candidate.trust == "local-memory" || candidate.trust == "plan" {
            reasons.push("trusted_local_source".to_owned());
        }
        if candidate.trust == "external-reference" {
            reasons.push("external_untrusted".to_owned());
        }
        if candidate.estimated_tokens > budget * 0.35 {
            reasons.push("high_token_cost".to_owned());
        }
        if unknown_coverage == 0.0 {
            reasons.push("low_uncertainty_reduction".to_owned());
        }

        scored.push(ContextUncertaintyScore {
            id: candidate.id.clone(),
            source_id: candidate.source_id.clone(),
            score,
            expected_uncertainty_reduction,
            reasons,
        });
    }

    scored.sort_by(|left, right| {
        let delta = right.score - left.score;
        if delta != 0.0 && !delta.is_nan() {
            if delta < 0.0 {
                Ordering::Less
            } else {
                Ordering::Greater
            }
        } else {
            compare_ids(&left.id, &right.id)
        }
    });
    let end = slice_end(scored.len(), limit);
    scored.truncate(end);
    scored
}

/// Selects uncertainty-reducing context ids exactly like
/// `selectUncertaintyReducingIds` in `harness/context-engine.ts`.
pub fn select_uncertainty_reducing_ids(
    scores: &[ContextUncertaintyScore],
    token_budget: f64,
    candidate_tokens: &HashMap<String, f64>,
) -> Vec<String> {
    let mut selected = Vec::new();
    let mut used = 0.0;
    for score in scores {
        if score.expected_uncertainty_reduction <= 0.0 {
            continue;
        }
        let tokens = candidate_tokens.get(&score.id).copied().unwrap_or(0.0);
        if used + tokens > token_budget && !selected.is_empty() {
            continue;
        }
        selected.push(score.id.clone());
        used += tokens;
        if selected.len() >= 12 {
            break;
        }
    }
    selected
}
