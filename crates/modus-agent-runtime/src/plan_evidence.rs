//! Pure Plan acceptance-evidence composition.

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::required_checks::is_plan_criterion_linked_to_todos;

fn hash_content(content: &str) -> String {
    let digest = Sha256::digest(content.as_bytes());
    digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>()[..16]
        .to_owned()
}

fn check_label(check_kind: &str) -> Option<&'static str> {
    match check_kind {
        "tests" => Some("Tests"),
        "typecheck" => Some("Typecheck"),
        "lint" => Some("Lint"),
        "build" => Some("Build"),
        _ => None,
    }
}

fn nonempty_string(value: Option<&Value>) -> bool {
    value
        .and_then(Value::as_str)
        .is_some_and(|value| !value.is_empty())
}

/// Projects matching harness QA evidence onto linked plan acceptance criteria.
pub fn plan_evidence_from_qa(plan: &Value, qa: &Value) -> Vec<Value> {
    let Some(spec) = plan.get("spec") else {
        return Vec::new();
    };
    let empty_todos = Vec::new();
    let todos = plan
        .get("todos")
        .and_then(Value::as_array)
        .unwrap_or(&empty_todos);
    let empty_criteria = Vec::new();
    let criteria = spec
        .get("acceptanceCriteria")
        .and_then(Value::as_array)
        .unwrap_or(&empty_criteria);
    let empty_evidence = Vec::new();
    let qa_evidence = qa
        .get("evidence")
        .and_then(Value::as_array)
        .unwrap_or(&empty_evidence);
    let qa_cancelled = qa.get("status").and_then(Value::as_str) == Some("cancelled");
    let plan_id = plan.get("id").and_then(Value::as_str).unwrap_or("");
    let mut evidence = Vec::new();

    for criterion in criteria {
        let required_checks = criterion
            .get("requiredCheckKinds")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>();
        if required_checks.is_empty() || !is_plan_criterion_linked_to_todos(criterion, todos) {
            continue;
        }
        let criterion_id = criterion.get("id").and_then(Value::as_str).unwrap_or("");
        for check_kind in required_checks {
            let Some(label) = check_label(check_kind) else {
                continue;
            };
            let Some(reference) = qa_evidence
                .iter()
                .find(|item| item.get("label").and_then(Value::as_str) == Some(label))
            else {
                continue;
            };
            if !nonempty_string(reference.get("id"))
                || !nonempty_string(reference.get("eventId"))
                || (qa_cancelled
                    && reference.get("status").and_then(Value::as_str) == Some("passed"))
            {
                continue;
            }
            let mut projected = reference.as_object().cloned().unwrap_or_else(Map::new);
            let reference_id = reference.get("id").and_then(Value::as_str).unwrap_or("");
            projected.insert(
                "id".to_owned(),
                Value::String(hash_content(&format!(
                    "{plan_id}:{criterion_id}:{check_kind}:{reference_id}"
                ))),
            );
            projected.insert(
                "criterionId".to_owned(),
                Value::String(criterion_id.to_owned()),
            );
            evidence.push(Value::Object(projected));
        }
    }
    evidence
}
