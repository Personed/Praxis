//! Pure required-check directive extraction and plan composition.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

const ACTIONS: &str = r"(?i)(?-u:\b)(?:run|execute|rerun|verify|check|executar|rode|roda|rodar|faça|faca|fazer|verifique|verificar|reexecute|skip|avoid|evite)(?-u:\b)";
const CLAUSE_BOUNDARIES: &str = r"(?i)[.!?;\n]|(?-u:\b)(?:but|however|instead|mas|porém|porem)(?-u:\b)|(?-u:\b)(?:run|execute|rerun|verify|check|executar|rode|roda|rodar|faça|faca|fazer|verifique|verificar|reexecute|skip|avoid|evite)(?-u:\b)";
const CLAUSE_START_BOUNDARIES: &str =
    r"(?i)[.!?;,\n]|(?-u:\b)(?:but|however|instead|mas|porém|porem)(?-u:\b)";
const NEGATION: &str =
    r"(?i)(?-u:\b)(?:do\s+not|don't|dont|never|avoid|skip|not|não|nao|nunca|evite)\s*$";
const TARGET_NEGATION: &str = r"(?i)(?-u:\b)(?:do\s+not|don't|dont|never|avoid|skip|não|nao|nunca|evite)\s+(?:(?:run|execute|rerun|verify|check|executar|rode|rodar|verifique|verificar|reexecute)\s+)?$";
const AMBIGUOUS: &str = r"(?i)(?-u:\b)(?:maybe|perhaps|possibly|maybe\s+we\s+should|do\s+we\s+need\s+to|should\s+we)\s*$";
const QUOTED_OR_CODE: &str = r#"```[\s\S]*?```|`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’"#;
const BLOCKQUOTE: &str = r"(?m)^\s{0,3}>.*$";
const TEST_TARGET: &str = r"(?i)(?-u:\b)(?:tests?|testes?|vitest|jest)(?-u:\b)";
const TYPECHECK_TARGET: &str = r"(?i)(?-u:\b)type[ -]?check(?-u:\b)";
const LINT_TARGET: &str = r"(?i)(?-u:\b)(?:lint|eslint|biome)(?-u:\b)";
const BUILD_TARGET: &str = r"(?i)(?-u:\b)build(?-u:\b)";

fn regex(pattern: &str) -> &'static Regex {
    static ACTIONS_RE: OnceLock<Regex> = OnceLock::new();
    static CLAUSE_RE: OnceLock<Regex> = OnceLock::new();
    static CLAUSE_START_RE: OnceLock<Regex> = OnceLock::new();
    static NEGATION_RE: OnceLock<Regex> = OnceLock::new();
    static TARGET_NEGATION_RE: OnceLock<Regex> = OnceLock::new();
    static AMBIGUOUS_RE: OnceLock<Regex> = OnceLock::new();
    static QUOTED_RE: OnceLock<Regex> = OnceLock::new();
    static BLOCKQUOTE_RE: OnceLock<Regex> = OnceLock::new();
    static TEST_RE: OnceLock<Regex> = OnceLock::new();
    static TYPECHECK_RE: OnceLock<Regex> = OnceLock::new();
    static LINT_RE: OnceLock<Regex> = OnceLock::new();
    static BUILD_RE: OnceLock<Regex> = OnceLock::new();
    let (cell, source) = match pattern {
        "actions" => (&ACTIONS_RE, ACTIONS),
        "clause" => (&CLAUSE_RE, CLAUSE_BOUNDARIES),
        "clause_start" => (&CLAUSE_START_RE, CLAUSE_START_BOUNDARIES),
        "negation" => (&NEGATION_RE, NEGATION),
        "target_negation" => (&TARGET_NEGATION_RE, TARGET_NEGATION),
        "ambiguous" => (&AMBIGUOUS_RE, AMBIGUOUS),
        "quoted" => (&QUOTED_RE, QUOTED_OR_CODE),
        "blockquote" => (&BLOCKQUOTE_RE, BLOCKQUOTE),
        "tests" => (&TEST_RE, TEST_TARGET),
        "typecheck" => (&TYPECHECK_RE, TYPECHECK_TARGET),
        "lint" => (&LINT_RE, LINT_TARGET),
        "build" => (&BUILD_RE, BUILD_TARGET),
        _ => unreachable!(),
    };
    cell.get_or_init(|| Regex::new(source).unwrap())
}

fn clause_start_before(text: &str, position: usize) -> usize {
    let mut clause_start = 0;
    for boundary in regex("clause_start").find_iter(&text[..position]) {
        clause_start = boundary.end();
    }
    clause_start
}

fn is_negated(text: &str, action_start: usize, target_start: usize) -> bool {
    let action_clause_start = clause_start_before(text, action_start);
    let target_clause_start = clause_start_before(text, target_start);
    let action_prefix = &text[action_clause_start..action_start];
    let target_prefix = &text[target_clause_start..target_start];
    regex("negation").is_match(action_prefix) || regex("target_negation").is_match(target_prefix)
}

fn is_ambiguous(text: &str, action_start: usize) -> bool {
    let prefix = &text[clause_start_before(text, action_start)..action_start];
    regex("ambiguous").is_match(prefix)
}

fn scrub_cited_instructions(message: &str) -> String {
    let without_quoted = regex("quoted").replace_all(message, " ");
    regex("blockquote")
        .replace_all(&without_quoted, " ")
        .into_owned()
}

fn target_patterns() -> [(&'static str, &'static str); 4] {
    [
        ("tests", "tests"),
        ("typecheck", "typecheck"),
        ("lint", "lint"),
        ("build", "build"),
    ]
}

/// Extracts affirmative or prohibited check obligations with the same final-
/// directive-wins behavior as `harness/required-checks.ts`.
pub fn requested_check_kinds(message: &str, prohibited: bool) -> Vec<&'static str> {
    let text = scrub_cited_instructions(message);
    let mut final_directives = HashMap::<&'static str, (bool, usize)>::new();

    for action in regex("actions").find_iter(&text) {
        let position = action.start();
        let action_end = action.end();
        let next_boundary = regex("clause")
            .find_iter(&text[action_end..])
            .next()
            .map(|boundary| action_end + boundary.start());
        let target_end = next_boundary.unwrap_or(text.len());
        let target_window = &text[position..target_end];
        if is_ambiguous(&text, position) {
            continue;
        }

        for (kind, pattern) in target_patterns() {
            for target in regex(pattern).find_iter(target_window) {
                let target_start = position + target.start();
                let is_prohibited = is_negated(&text, position, target_start)
                    || matches!(
                        action.as_str().to_ascii_lowercase().as_str(),
                        "skip" | "avoid" | "evite"
                    );
                let replace = final_directives
                    .get(kind)
                    .is_none_or(|(_, previous_position)| position >= *previous_position);
                if replace {
                    final_directives.insert(kind, (is_prohibited, position));
                }
            }
        }
    }

    target_patterns()
        .into_iter()
        .filter_map(|(kind, _)| {
            final_directives
                .get(kind)
                .filter(|(is_prohibited, _)| *is_prohibited == prohibited)
                .map(|_| kind)
        })
        .collect()
}

fn string_array(value: Option<&Value>) -> impl Iterator<Item = &str> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

/// Whether an acceptance criterion is linked to the executable plan todos.
pub fn is_plan_criterion_linked_to_todos(criterion: &Value, todos: &[Value]) -> bool {
    let todo_ids = todos
        .iter()
        .filter_map(|todo| todo.get("id").and_then(Value::as_str))
        .collect::<HashSet<_>>();
    let criterion_id = criterion.get("id").and_then(Value::as_str).unwrap_or("");
    string_array(criterion.get("todoIds")).any(|todo_id| todo_ids.contains(todo_id))
        || todos.iter().any(|todo| {
            string_array(todo.get("acceptanceCriterionIds")).any(|id| id == criterion_id)
        })
}

/// Composes user-requested and plan-linked required checks, then removes any
/// checks whose latest directive is prohibitive.
pub fn required_checks_for_run(
    mode: Option<&str>,
    message: &str,
    plan: Option<&Value>,
) -> Vec<String> {
    if mode.unwrap_or("build") != "build" {
        return Vec::new();
    }
    let mut checks = requested_check_kinds(message, false)
        .into_iter()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if let Some(spec) = plan.and_then(|plan| plan.get("spec")) {
        let empty_todos = Vec::new();
        let todos = plan
            .and_then(|plan| plan.get("todos"))
            .and_then(Value::as_array)
            .unwrap_or(&empty_todos);
        for criterion in spec
            .get("acceptanceCriteria")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if is_plan_criterion_linked_to_todos(criterion, todos) {
                checks.extend(string_array(criterion.get("requiredCheckKinds")).map(str::to_owned));
            }
        }
    }
    let prohibited = requested_check_kinds(message, true)
        .into_iter()
        .collect::<HashSet<_>>();
    let mut seen = HashSet::new();
    checks
        .into_iter()
        .filter(|check| !prohibited.contains(check.as_str()))
        .filter(|check| seen.insert(check.clone()))
        .collect()
}
