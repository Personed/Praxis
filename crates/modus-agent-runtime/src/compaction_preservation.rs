//! Pure structured-state preservation rendered into real compaction summaries.
//!
//! This module mirrors `harness/compaction/compaction-preservation.ts` and
//! `evidence-preservation.ts`. It contains no extraction, hook, Pi-routing or
//! storage behavior: callers provide already-materialized JSON-compatible
//! state and receive the deterministic preservation decisions/strings.

use std::cmp::Ordering;
use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::js::{json_stringify, ordered_keys, to_js_string, truthy};

pub const EVIDENCE_CATEGORIES: [&str; 6] = [
    "qa_check",
    "harness_decision",
    "plan_acceptance",
    "checkpoint",
    "failure_attempt",
    "user_confirmation",
];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EvidencePreservationRule {
    pub preserve_all: bool,
    pub max_count: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PreservedEvidence {
    pub id: String,
    pub category: String,
    /// Finite epoch milliseconds. Durable production evidence cannot carry
    /// NaN or infinities through JSON; ordering those non-values is outside
    /// this port's supported input domain.
    pub timestamp: f64,
    pub summary: String,
    pub details: Option<Map<String, Value>>,
    pub tags: Option<Vec<String>>,
}

fn default_evidence_rule(category: &str) -> EvidencePreservationRule {
    match category {
        "harness_decision" => EvidencePreservationRule {
            preserve_all: false,
            max_count: Some(10.0),
        },
        "checkpoint" => EvidencePreservationRule {
            preserve_all: false,
            max_count: Some(5.0),
        },
        "failure_attempt" => EvidencePreservationRule {
            preserve_all: false,
            max_count: Some(15.0),
        },
        _ => EvidencePreservationRule {
            preserve_all: true,
            max_count: None,
        },
    }
}

pub fn default_evidence_rules() -> HashMap<String, EvidencePreservationRule> {
    EVIDENCE_CATEGORIES
        .iter()
        .map(|category| ((*category).to_owned(), default_evidence_rule(category)))
        .collect()
}

fn evidence_rules(
    custom_rules: Option<&HashMap<String, EvidencePreservationRule>>,
) -> HashMap<String, EvidencePreservationRule> {
    let mut rules = default_evidence_rules();
    if let Some(custom_rules) = custom_rules {
        for (category, rule) in custom_rules {
            rules.insert(category.clone(), *rule);
        }
    }
    rules
}

fn to_integer_or_infinity(value: f64) -> f64 {
    if value.is_nan() {
        0.0
    } else if value.is_infinite() {
        value
    } else {
        value.trunc()
    }
}

fn slice_from(values: &[PreservedEvidence], start: f64) -> Vec<PreservedEvidence> {
    let len = values.len();
    let integer = to_integer_or_infinity(start);
    let from = if integer < 0.0 {
        let relative = len as f64 + integer;
        if relative <= 0.0 {
            0
        } else {
            relative as usize
        }
    } else if integer >= len as f64 {
        len
    } else {
        integer as usize
    };
    values[from..].to_vec()
}

fn timestamp_order(left: &PreservedEvidence, right: &PreservedEvidence) -> Ordering {
    let difference = left.timestamp - right.timestamp;
    if difference.is_nan() || difference == 0.0 {
        Ordering::Equal
    } else if difference < 0.0 {
        Ordering::Less
    } else {
        Ordering::Greater
    }
}

/// Stable chronological ordering. Production evidence timestamps are finite
/// epoch milliseconds; durable JSON cannot carry NaN or infinities. The
/// subtraction comparator is still evaluated rather than a bare integer
/// ordering because that is the exact JavaScript comparator semantics.
fn sort_by_timestamp(values: &mut [PreservedEvidence]) {
    values.sort_by(timestamp_order);
}

/// Extracts and filters evidence according to the same default/custom rule
/// merge, allowed-category set, grouping and stable chronological ordering as
/// TypeScript.
pub fn filter_preserved_evidence(
    items: &[PreservedEvidence],
    allowed_categories: Option<&[String]>,
    custom_rules: Option<&HashMap<String, EvidencePreservationRule>>,
) -> Vec<PreservedEvidence> {
    let rules = evidence_rules(custom_rules);
    let include_all = allowed_categories.is_none();
    let mut grouped: Vec<(String, Vec<PreservedEvidence>)> = Vec::new();

    for item in items {
        let included = include_all
            || allowed_categories
                .unwrap_or(&[])
                .iter()
                .any(|allowed| allowed == &item.category);
        if !included {
            continue;
        }
        if let Some((_, list)) = grouped.iter_mut().find(|(name, _)| name == &item.category) {
            list.push(item.clone());
        } else {
            grouped.push((item.category.clone(), vec![item.clone()]));
        }
    }

    let mut result = Vec::new();
    for (category, mut list) in grouped {
        sort_by_timestamp(&mut list);
        let Some(rule) = rules.get(&category) else {
            continue;
        };
        let preserve_everything = rule.preserve_all
            || rule
                .max_count
                .is_none_or(|max_count| max_count == 0.0 || max_count.is_nan());
        if preserve_everything {
            result.extend(list);
        } else {
            let max_count = rule.max_count.unwrap_or(0.0);
            result.extend(slice_from(&list, -max_count));
        }
    }
    sort_by_timestamp(&mut result);
    result
}

fn floor_div(left: i64, right: i64) -> i64 {
    left.div_euclid(right)
}

fn js_iso_date_time(timestamp: f64) -> String {
    // Howard Hinnant's proleptic-Gregorian civil-from-days conversion, using
    // ECMAScript's UTC day numbering (day zero is 1970-01-01).
    let clipped = timestamp.trunc();
    let days = (clipped / 86_400_000.0).floor() as i64;
    let day_milliseconds = clipped.rem_euclid(86_400_000.0);
    let z = days + 719_468;
    let era = floor_div(z, 146_097);
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = month_prime + if month_prime < 10 { 3 } else { -9 };
    if month <= 2 {
        year += 1;
    }

    let year_text = if (0..=9_999).contains(&year) {
        format!("{year:04}")
    } else if year >= 0 {
        format!("+{year:06}")
    } else {
        format!("-{year:06}", year = year.abs())
    };
    let hour = (day_milliseconds / 3_600_000.0).floor() as u64;
    let minute = ((day_milliseconds % 3_600_000.0) / 60_000.0).floor() as u64;
    let second = ((day_milliseconds % 60_000.0) / 1000.0).floor() as u64;
    let millisecond = (day_milliseconds % 1000.0) as u64;
    format!("{year_text}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millisecond:03}Z")
}

/// `new Date(timestamp).toISOString().slice(11, 19)`, including the fixed-width
/// slice artifact produced when expanded six-digit years shift the time field.
fn js_time_of_day(timestamp: f64) -> String {
    js_iso_date_time(timestamp)
        .chars()
        .skip(11)
        .take(8)
        .collect()
}

fn detail_text(value: &Value) -> String {
    match value {
        Value::Null | Value::Array(_) | Value::Object(_) => json_stringify(value, ""),
        _ => to_js_string(value),
    }
}

fn format_details(details: &Map<String, Value>) -> String {
    ordered_keys(details)
        .into_iter()
        .map(|key| format!("{key}={}", detail_text(&details[key.as_str()])))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Formats preserved evidence with the exact section order and blank-line
/// layout of the TypeScript compaction-summary markdown block.
pub fn format_preserved_evidence_markdown(evidence: &[PreservedEvidence]) -> String {
    if evidence.is_empty() {
        return String::new();
    }

    let mut sections: HashMap<&str, Vec<String>> = EVIDENCE_CATEGORIES
        .iter()
        .map(|category| (*category, Vec::new()))
        .collect();
    for item in evidence {
        let mut line = format!("- [{}] {}", js_time_of_day(item.timestamp), item.summary);
        if let Some(details) = &item.details
            && !details.is_empty()
        {
            line.push_str(&format!(" ({})", format_details(details)));
        }
        if let Some(lines) = sections.get_mut(item.category.as_str()) {
            lines.push(line);
        }
    }

    let mut output = vec!["### Preserved Harness Evidence (Pre-Compaction Integrity)".to_owned()];
    for (category, title) in [
        ("plan_acceptance", "#### Plan & Specifications Accepted:"),
        ("qa_check", "#### QA Checks & Verification Results:"),
        ("user_confirmation", "#### User Confirmations & Clearances:"),
        (
            "harness_decision",
            "#### Key Architectural & Harness Decisions:",
        ),
        ("failure_attempt", "#### Known Failures & Guard Warnings:"),
        ("checkpoint", "#### Checkpoints:"),
    ] {
        let lines = sections.get(category).cloned().unwrap_or_default();
        if !lines.is_empty() {
            output.push(title.to_owned());
            output.extend(lines);
        }
    }
    output.join("\n\n")
}

fn string_array(value: Option<&Value>) -> Vec<&str> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

fn push_section(lines: &mut Vec<String>, title: &str, items: Vec<&str>) {
    if items.is_empty() {
        return;
    }
    lines.push(format!("### {title}"));
    lines.extend(items.into_iter().map(|item| format!("- {item}")));
    lines.push(String::new());
}

fn criterion_status_label(status: &str) -> &str {
    match status {
        "pending" => "pendente",
        "verified" => "verificado",
        "failed" => "falhou",
        "unknown" => "desconhecido",
        "blocked" => "bloqueado",
        "user_confirmed" => "confirmado pelo usuário",
        other => other,
    }
}

fn object_string<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// Renders the deterministic structured preservation block. Empty input
/// renders an empty string, exactly like the TypeScript helper.
pub fn build_preservation_markdown(input: &Value) -> String {
    let mut lines: Vec<String> = Vec::new();
    let state = input.get("taskState").filter(|value| !value.is_null());
    let objective = input.get("objective").and_then(Value::as_str);

    if state.is_some() || truthy(input.get("objective")) {
        lines.push("### Objetivo e estado da tarefa".to_owned());
        if truthy(input.get("objective")) {
            lines.push(format!("- Objetivo: {}", objective.unwrap_or_default()));
        }
        if let Some(state) = state {
            let classification = state.get("classification").cloned().unwrap_or(Value::Null);
            lines.push(format!(
                "- Fase: {}; verificação: {}; classificação: {}",
                object_string(state, "phase"),
                object_string(state, "verificationStatus"),
                object_string(&classification, "taskType"),
            ));
            if truthy(state.get("revision")) {
                lines.push(format!(
                    "- Revisão do workspace: {}",
                    object_string(state, "revision")
                ));
            }
            let evidence_refs = state
                .get("evidenceRefs")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if !evidence_refs.is_empty() {
                lines.push(
                    "- Referências de evidência (eventos duráveis resolvíveis por id):".to_owned(),
                );
                for reference in evidence_refs {
                    let mut parts = vec![
                        object_string(&reference, "eventId").to_owned(),
                        object_string(&reference, "kind").to_owned(),
                        object_string(&reference, "status").to_owned(),
                    ];
                    if truthy(reference.get("criterionId")) {
                        parts.push(format!(
                            "critério {}",
                            object_string(&reference, "criterionId")
                        ));
                    }
                    if truthy(reference.get("revision")) {
                        parts.push(format!("rev {}", object_string(&reference, "revision")));
                    }
                    lines.push(format!("  - {}", parts.join(" · ")));
                }
            }
        }
        lines.push(String::new());
    }

    if let Some(state) = state {
        let criteria = state
            .get("criteria")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if !criteria.is_empty() {
            lines.push("### Critérios de aceitação".to_owned());
            for criterion in criteria {
                let status = object_string(&criterion, "status");
                let label = criterion_status_label(status);
                let criterion_id = object_string(&criterion, "criterionId");
                let source = object_string(&criterion, "source");
                let description = input
                    .get("criterionDescriptions")
                    .and_then(Value::as_object)
                    .and_then(|descriptions| descriptions.get(criterion_id))
                    .and_then(Value::as_str)
                    .filter(|description| !description.is_empty());
                lines.push(format!(
                    "- [{label}] {criterion_id} ({source}){}",
                    description
                        .map(|description| format!(" — {description}"))
                        .unwrap_or_default()
                ));
            }
            lines.push(String::new());
        }
    }

    push_section(
        &mut lines,
        "Decisões tomadas",
        string_array(input.get("decisions")),
    );
    push_section(
        &mut lines,
        "Falhas recentes do run",
        string_array(input.get("activeErrors")),
    );
    push_section(
        &mut lines,
        "Evidências",
        string_array(input.get("evidence")),
    );

    let spill_ids = string_array(input.get("spillIds"));
    if !spill_ids.is_empty() {
        lines.push("### Referências spill recuperáveis".to_owned());
        lines.push(
            "- Outputs grandes foram vertidos para armazenamento e continuam recuperáveis com retrieve_spilled_tool_result (argumento spill_id) usando estes IDs:"
                .to_owned(),
        );
        lines.extend(
            spill_ids
                .into_iter()
                .map(|spill_id| format!("- {spill_id}")),
        );
        lines.push(String::new());
    }

    if lines.is_empty() {
        return String::new();
    }
    let mut output = vec![
        String::new(),
        "---".to_owned(),
        String::new(),
        "## Estado estruturado preservado (Modus harness — não descartar)".to_owned(),
        String::new(),
    ];
    output.extend(lines);
    output.push(
        "Estas informações são o estado autoritativo da tarefa em andamento e devem orientar a continuação do trabalho após a compactação."
            .to_owned(),
    );
    output.push(String::new());
    output.join("\n")
}

/// Appends the preservation block to a native compaction summary.
pub fn append_preservation_to_summary(native_summary: &str, input: &Value) -> String {
    let block = build_preservation_markdown(input);
    if block.is_empty() {
        return native_summary.to_owned();
    }
    format!("{native_summary}{block}")
}
