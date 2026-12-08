//! Pure revision-scoped project impact estimation.
//!
//! Mirrors the deterministic `estimateProjectImpact` decision from
//! `harness/project-model.ts`. Git revision resolution, filesystem access and
//! CodeGraph discovery stay outside this unrouted port.

use serde_json::{Map, Value};

use crate::js::{number_value, utf16_len};

#[derive(Clone, Debug, PartialEq)]
pub struct ProjectModelImpactInput {
    pub revision: Option<String>,
    pub changed_paths: Vec<String>,
    pub codegraph_hit_paths: Vec<String>,
    pub plan_criterion_count: f64,
    pub verified_memory_count: f64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProjectImpactConfidence {
    Unknown,
    Low,
    Medium,
    High,
}

impl ProjectImpactConfidence {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProjectBlastRadius {
    None,
    Local,
    Module,
    CrossModule,
    Unknown,
}

impl ProjectBlastRadius {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Local => "local",
            Self::Module => "module",
            Self::CrossModule => "cross_module",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProjectImpactEstimate {
    pub revision: Option<String>,
    pub blast_radius: ProjectBlastRadius,
    pub impacted_path_count: usize,
    pub confidence: ProjectImpactConfidence,
    pub unknown_reasons: Vec<String>,
    pub reason_codes: Vec<String>,
}

impl ProjectImpactEstimate {
    pub fn to_json(&self) -> Value {
        let mut out = Map::new();
        if let Some(revision) = &self.revision {
            out.insert("revision".to_owned(), Value::String(revision.clone()));
        }
        out.insert(
            "blastRadius".to_owned(),
            Value::String(self.blast_radius.as_str().to_owned()),
        );
        out.insert(
            "impactedPathCount".to_owned(),
            number_value(self.impacted_path_count as f64),
        );
        out.insert(
            "confidence".to_owned(),
            Value::String(self.confidence.as_str().to_owned()),
        );
        out.insert(
            "unknownReasons".to_owned(),
            Value::Array(
                self.unknown_reasons
                    .iter()
                    .cloned()
                    .map(Value::String)
                    .collect(),
            ),
        );
        out.insert(
            "reasonCodes".to_owned(),
            Value::Array(
                self.reason_codes
                    .iter()
                    .cloned()
                    .map(Value::String)
                    .collect(),
            ),
        );
        Value::Object(out)
    }
}

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/")
        .strip_prefix("./")
        .unwrap_or(&path.replace('\\', "/"))
        .to_lowercase()
}

fn subsystem(path: &str) -> String {
    let normalized = normalize_path(path);
    let segments = normalized
        .split('/')
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>();
    if let Some(source_root_index) = segments.iter().position(|segment| *segment == "src") {
        return segments
            .get(source_root_index + 1)
            .map(|segment| (*segment).to_owned())
            .unwrap_or_default();
    }
    if segments.len() > 1 {
        segments[0].to_owned()
    } else {
        String::new()
    }
}

fn push_unique(values: &mut Vec<String>, value: String) {
    if !values.iter().any(|existing| existing == &value) {
        values.push(value);
    }
}

fn dedupe(values: Vec<String>) -> Vec<String> {
    let mut output = Vec::new();
    for value in values {
        push_unique(&mut output, value);
    }
    output
}

fn confidence_from_signals(
    path_count: usize,
    hit_count: usize,
    has_revision: bool,
) -> ProjectImpactConfidence {
    if path_count == 0 && hit_count == 0 {
        return ProjectImpactConfidence::Unknown;
    }
    if !has_revision && path_count == 0 {
        return ProjectImpactConfidence::Unknown;
    }
    if path_count >= 4 || hit_count >= 6 {
        return ProjectImpactConfidence::High;
    }
    if path_count >= 2 || hit_count >= 2 {
        return ProjectImpactConfidence::Medium;
    }
    ProjectImpactConfidence::Low
}

/// Ephemeral, revision-scoped impact estimate. Missing typed edges yield
/// `unknown` rather than inferred certainty, exactly as the TypeScript helper.
pub fn estimate_project_impact(input: &ProjectModelImpactInput) -> ProjectImpactEstimate {
    let paths = dedupe(
        input
            .changed_paths
            .iter()
            .map(|path| normalize_path(path))
            .filter(|path| {
                let length = utf16_len(path);
                length > 0 && length <= 512 && !path.contains("..")
            })
            .collect(),
    );
    let valid_hit_paths = input
        .codegraph_hit_paths
        .iter()
        .filter(|path| {
            let length = utf16_len(path);
            length > 0 && length <= 512
        })
        .collect::<Vec<_>>();
    let valid_hit_count = valid_hit_paths.len();
    let hit_paths = dedupe(
        valid_hit_paths
            .iter()
            .map(|path| normalize_path(path))
            .collect(),
    );
    let mut union_paths = paths.clone();
    for path in &hit_paths {
        push_unique(&mut union_paths, path.clone());
    }
    let mut subsystems = Vec::new();
    for path in &union_paths {
        let subsystem = subsystem(path);
        if !subsystem.is_empty() {
            push_unique(&mut subsystems, subsystem);
        }
    }

    let mut unknown_reasons: Vec<String> = Vec::new();
    let mut reason_codes: Vec<String> = Vec::new();
    let has_revision = input
        .revision
        .as_deref()
        .is_some_and(|revision| !revision.is_empty());

    if !has_revision {
        unknown_reasons.push("missing_revision".to_owned());
        reason_codes.push("revision_absent".to_owned());
    }
    if union_paths.is_empty() {
        unknown_reasons.push("no_typed_paths".to_owned());
        reason_codes.push("empty_scope".to_owned());
    }
    if hit_paths.is_empty() && !paths.is_empty() {
        unknown_reasons.push("no_codegraph_edges".to_owned());
        reason_codes.push("codegraph_absent".to_owned());
    }
    if input.plan_criterion_count > 0.0 {
        reason_codes.push("plan_criteria_present".to_owned());
    }
    if input.verified_memory_count > 0.0 {
        reason_codes.push("verified_memory_present".to_owned());
    }

    let blast_radius = if union_paths.is_empty() {
        if unknown_reasons.is_empty() {
            ProjectBlastRadius::None
        } else {
            ProjectBlastRadius::Unknown
        }
    } else if subsystems.len() >= 3 || union_paths.len() >= 8 {
        reason_codes.push("cross_module_scope".to_owned());
        ProjectBlastRadius::CrossModule
    } else if subsystems.len() >= 2 || union_paths.len() >= 4 {
        reason_codes.push("module_scope".to_owned());
        ProjectBlastRadius::Module
    } else {
        reason_codes.push("local_scope".to_owned());
        ProjectBlastRadius::Local
    };

    let confidence = confidence_from_signals(paths.len(), valid_hit_count, has_revision);
    if confidence == ProjectImpactConfidence::Unknown
        && !unknown_reasons
            .iter()
            .any(|reason| reason == "no_typed_paths")
    {
        unknown_reasons.push("insufficient_typed_signals".to_owned());
    }

    ProjectImpactEstimate {
        revision: has_revision.then(|| input.revision.clone().unwrap_or_default()),
        blast_radius,
        impacted_path_count: union_paths.len(),
        confidence,
        unknown_reasons,
        reason_codes: dedupe(reason_codes),
    }
}
