//! Pure QA output extraction and test-count metadata decisions.

use std::collections::HashMap;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Map, Value};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum QACheckOutputCapture {
    Complete,
    Truncated,
    SpilledPreview,
    Incremental,
    Absent,
    Unsupported,
    Unknown,
}

impl QACheckOutputCapture {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Complete => "complete",
            Self::Truncated => "truncated",
            Self::SpilledPreview => "spilled-preview",
            Self::Incremental => "incremental",
            Self::Absent => "absent",
            Self::Unsupported => "unsupported",
            Self::Unknown => "unknown",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "complete" => Some(Self::Complete),
            "truncated" => Some(Self::Truncated),
            "spilled-preview" => Some(Self::SpilledPreview),
            "incremental" => Some(Self::Incremental),
            "absent" => Some(Self::Absent),
            "unsupported" => Some(Self::Unsupported),
            "unknown" => Some(Self::Unknown),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct QACheckOutputFacts {
    pub zero_tests_indicator: bool,
    pub skipped_only_indicator: bool,
    pub positive_execution: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct QACheckOutputMetadata {
    pub parser: &'static str,
    pub capture: QACheckOutputCapture,
    pub facts: Option<QACheckOutputFacts>,
}

pub fn qa_check_output_metadata_value(metadata: &QACheckOutputMetadata) -> Value {
    let mut object = Map::new();
    object.insert("version".to_owned(), Value::Number(1.into()));
    object.insert(
        "parser".to_owned(),
        Value::String(metadata.parser.to_owned()),
    );
    object.insert(
        "capture".to_owned(),
        Value::String(metadata.capture.as_str().to_owned()),
    );
    if let Some(facts) = &metadata.facts {
        let mut facts_object = Map::new();
        if facts.zero_tests_indicator {
            facts_object.insert("zeroTestsIndicator".to_owned(), Value::Bool(true));
        }
        if facts.skipped_only_indicator {
            facts_object.insert("skippedOnlyIndicator".to_owned(), Value::Bool(true));
        }
        if facts.positive_execution {
            facts_object.insert("positiveExecution".to_owned(), Value::Bool(true));
        }
        object.insert("facts".to_owned(), Value::Object(facts_object));
    }
    Value::Object(object)
}

// ECMAScript `\s` includes U+FEFF and excludes U+0085, unlike regex crate Unicode `\s`.
const JS_REGEX_WHITESPACE: &str = r"[\x09\x0a\x0b\x0c\x0d\x20\x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]";

fn regex_once(slot: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    slot.get_or_init(|| Regex::new(&pattern.replace(r"\s", JS_REGEX_WHITESPACE)).unwrap())
}

fn ansi_csi_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_once(&RE, r"\x1b\[[0-?]*[ -/]*[@-~]")
}

fn strip_ansi(output: Option<&str>) -> Option<String> {
    output.map(|text| ansi_csi_regex().replace_all(text, "").into_owned())
}

fn jest_summary_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_once(&RE, r"(?i)(?:^|\n)\s*tests:\s*([^\n]*)")
}

fn jest_count_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_once(&RE, r"(?i)([0-9]+)\s+(?:passed|failed)(?-u:\b)")
}

fn skipped_todo_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_once(&RE, r"(?i)[0-9]+\s+(?:skipped|todo)(?-u:\b)")
}

fn tests_skipped_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_once(
        &RE,
        r"(?i)(?-u:\b)tests\s+[0-9]+\s+(?:skipped|todo)(?-u:\b)",
    )
}

fn tests_passed_failed_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_once(
        &RE,
        r"(?i)(?-u:\b)tests\s+[1-9][0-9]*\s+(?:passed|failed)(?-u:\b)",
    )
}

// JavaScript multiline `^` also follows CR, U+2028, and U+2029; regex crate `(?m)` follows only LF.
fn pending_skipped_line_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_once(
        &RE,
        "(?i)(?:^|[\\n\\r\u{2028}\u{2029}])\\s*[1-9][0-9]*\\s+(?:pending|skipped)(?-u:\\b)",
    )
}

fn passing_failing_line_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_once(
        &RE,
        "(?i)(?:^|[\\n\\r\u{2028}\u{2029}])\\s*[1-9][0-9]*\\s+(?:passing|failing)(?-u:\\b)",
    )
}

fn number(text: &str) -> f64 {
    text.parse::<f64>().unwrap_or(f64::NAN)
}

fn jest_executed_count(summary: &str) -> f64 {
    jest_count_regex()
        .captures_iter(summary)
        .map(|captures| number(captures.get(1).unwrap().as_str()))
        .sum()
}

fn indicates_skipped_only_tests(output: Option<&str>) -> bool {
    let Some(output) = strip_ansi(output) else {
        return false;
    };
    let jest_summary = jest_summary_regex()
        .captures(&output)
        .and_then(|captures| captures.get(1).map(|capture| capture.as_str()));
    if let Some(summary) = jest_summary
        && jest_executed_count(summary) == 0.0
        && skipped_todo_regex().is_match(summary)
    {
        return true;
    }
    if tests_skipped_regex().is_match(&output) && !tests_passed_failed_regex().is_match(&output) {
        return true;
    }
    pending_skipped_line_regex().is_match(&output)
        && !passing_failing_line_regex().is_match(&output)
}

fn zero_test_regexes() -> [&'static Regex; 5] {
    static NO_TESTS: OnceLock<Regex> = OnceLock::new();
    static ZERO_TESTS: OnceLock<Regex> = OnceLock::new();
    static TESTS_ZERO: OnceLock<Regex> = OnceLock::new();
    static ZERO_TOTAL: OnceLock<Regex> = OnceLock::new();
    static ZERO_PASSING: OnceLock<Regex> = OnceLock::new();
    [
        regex_once(
            &NO_TESTS,
            r"(?i)(?-u:\b)no test(?:s| files)?\s+(?:found|ran|executed)(?-u:\b)",
        ),
        regex_once(
            &ZERO_TESTS,
            r"(?i)(?-u:\b)0\s+tests?\s+(?:run|ran|executed|passed)(?-u:\b)",
        ),
        regex_once(
            &TESTS_ZERO,
            r"(?i)(?-u:\b)tests\s+0\s+(?:passed|failed|skipped|todo)(?-u:\b)",
        ),
        regex_once(
            &ZERO_TOTAL,
            r"(?i)(?:^|\n)\s*tests:\s*[^\n]*(?-u:\b)0\s+total(?-u:\b)",
        ),
        regex_once(
            &ZERO_PASSING,
            "(?i)(?:^|[\\n\\r\u{2028}\u{2029}])\\s*0\\s+passing(?-u:\\b)",
        ),
    ]
}

fn indicates_zero_tests(output: Option<&str>) -> bool {
    let Some(output) = strip_ansi(output) else {
        return false;
    };
    if indicates_skipped_only_tests(Some(&output)) {
        return true;
    }
    zero_test_regexes()
        .into_iter()
        .any(|pattern| pattern.is_match(&output))
}

fn positive_count_regexes() -> [&'static Regex; 3] {
    static TESTS_COUNT: OnceLock<Regex> = OnceLock::new();
    static LINE_COUNT: OnceLock<Regex> = OnceLock::new();
    static TESTS_RAN: OnceLock<Regex> = OnceLock::new();
    [
        regex_once(
            &TESTS_COUNT,
            r"(?i)(?-u:\b)tests\s+([0-9]+)\s+(?:passed|failed)(?-u:\b)",
        ),
        regex_once(
            &LINE_COUNT,
            "(?i)(?:^|[\\n\\r\u{2028}\u{2029}])\\s*([0-9]+)\\s+(?:passing|failing)(?-u:\\b)",
        ),
        regex_once(
            &TESTS_RAN,
            r"(?i)(?-u:\b)([0-9]+)\s+tests?\s+(?:ran|executed|passed|failed)(?-u:\b)",
        ),
    ]
}

fn has_positive_test_execution(output: Option<&str>) -> bool {
    let Some(output) = strip_ansi(output) else {
        return false;
    };
    if let Some(summary) = jest_summary_regex()
        .captures(&output)
        .and_then(|captures| captures.get(1).map(|capture| capture.as_str()))
        && jest_executed_count(summary) > 0.0
    {
        return true;
    }
    positive_count_regexes().into_iter().any(|pattern| {
        pattern
            .captures(&output)
            .and_then(|captures| captures.get(1))
            .is_some_and(|capture| number(capture.as_str()) > 0.0)
    })
}

#[derive(Clone, Debug, PartialEq)]
pub struct ExtractedShellToolOutput {
    pub capture: QACheckOutputCapture,
    pub output: Option<String>,
}

fn object_value(value: Option<&Value>) -> Option<&Map<String, Value>> {
    match value {
        Some(Value::Object(object)) => Some(object),
        _ => None,
    }
}

/// Extract terminal/bash output shape exactly like `extractShellToolOutputForQA`.
pub fn extract_shell_tool_output_for_qa(
    tool_name: &str,
    content: Option<&Value>,
    details: Option<&Value>,
) -> ExtractedShellToolOutput {
    let text_blocks: Vec<&str> = match content {
        Some(Value::Array(blocks)) => blocks
            .iter()
            .filter_map(|block| {
                let object = block.as_object()?;
                if object.get("type").and_then(Value::as_str) != Some("text") {
                    return None;
                }
                object.get("text").and_then(Value::as_str)
            })
            .collect(),
        _ => Vec::new(),
    };
    let text = if text_blocks.len() == 1 {
        Some(text_blocks[0])
    } else {
        None
    };

    if tool_name == "terminal_run" {
        let details = object_value(details);
        let Some(output) = details
            .and_then(|object| object.get("output"))
            .and_then(Value::as_str)
        else {
            return ExtractedShellToolOutput {
                capture: QACheckOutputCapture::Absent,
                output: None,
            };
        };
        if details
            .and_then(|object| object.get("truncated"))
            .and_then(Value::as_bool)
            == Some(true)
        {
            return ExtractedShellToolOutput {
                capture: QACheckOutputCapture::Truncated,
                output: None,
            };
        }
        return ExtractedShellToolOutput {
            capture: QACheckOutputCapture::Complete,
            output: Some(output.to_owned()),
        };
    }

    if tool_name != "bash" {
        return ExtractedShellToolOutput {
            capture: QACheckOutputCapture::Unsupported,
            output: None,
        };
    }
    let Some(text) = text else {
        return ExtractedShellToolOutput {
            capture: QACheckOutputCapture::Absent,
            output: None,
        };
    };
    if text.starts_with("[Large output spilled:") {
        return ExtractedShellToolOutput {
            capture: QACheckOutputCapture::SpilledPreview,
            output: None,
        };
    }
    let truncation = object_value(details).and_then(|object| object.get("truncation"));
    if object_value(truncation)
        .and_then(|object| object.get("truncated"))
        .and_then(Value::as_bool)
        == Some(true)
    {
        return ExtractedShellToolOutput {
            capture: QACheckOutputCapture::Truncated,
            output: None,
        };
    }
    ExtractedShellToolOutput {
        capture: QACheckOutputCapture::Complete,
        output: Some(text.to_owned()),
    }
}

pub fn create_js_test_output_metadata(
    capture: QACheckOutputCapture,
    output: Option<&str>,
) -> QACheckOutputMetadata {
    let mut metadata = QACheckOutputMetadata {
        parser: "js-test-summary-v1",
        capture,
        facts: None,
    };
    if capture != QACheckOutputCapture::Complete || output.is_none() {
        return metadata;
    }
    let zero_tests = indicates_zero_tests(output);
    let positive_execution = has_positive_test_execution(output);
    let mut facts = QACheckOutputFacts::default();
    let skipped_only = indicates_skipped_only_tests(output);
    if zero_tests && !skipped_only {
        facts.zero_tests_indicator = true;
    }
    if skipped_only {
        facts.skipped_only_indicator = true;
    }
    if positive_execution {
        facts.positive_execution = true;
    }
    if zero_tests || positive_execution {
        metadata.facts = Some(facts);
    }
    metadata
}

pub fn capture_js_test_output_metadata(
    tool_name: &str,
    content: Option<&Value>,
    details: Option<&Value>,
) -> QACheckOutputMetadata {
    let extracted = extract_shell_tool_output_for_qa(tool_name, content, details);
    create_js_test_output_metadata(extracted.capture, extracted.output.as_deref())
}

fn cargo_result_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_once(
        &RE,
        "(?i)(?:^|[\\n\\r\u{2028}\u{2029}])test result: (?:ok|FAILED)\\.\\s+([0-9]+) passed;\\s+([0-9]+) failed;\\s+([0-9]+) ignored;",
    )
}

/// Aggregate cargo `test result:` lines exactly like the TypeScript metadata parser.
pub fn create_cargo_test_output_metadata(
    capture: QACheckOutputCapture,
    output: Option<&str>,
) -> QACheckOutputMetadata {
    let mut metadata = QACheckOutputMetadata {
        parser: "cargo-test-summary-v1",
        capture,
        facts: None,
    };
    if capture != QACheckOutputCapture::Complete || output.is_none() {
        return metadata;
    }
    let stripped = strip_ansi(output).unwrap_or_default();
    let mut result_lines = 0.0;
    let mut passed = 0.0;
    let mut failed = 0.0;
    let mut ignored = 0.0;
    for captures in cargo_result_regex().captures_iter(&stripped) {
        result_lines += 1.0;
        passed += number(captures.get(1).unwrap().as_str());
        failed += number(captures.get(2).unwrap().as_str());
        ignored += number(captures.get(3).unwrap().as_str());
    }
    if result_lines == 0.0 {
        return metadata;
    }
    let mut facts = QACheckOutputFacts::default();
    let executed = passed + failed;
    if executed > 0.0 {
        facts.positive_execution = true;
    } else if ignored > 0.0 {
        facts.skipped_only_indicator = true;
    } else {
        facts.zero_tests_indicator = true;
    }
    metadata.facts = Some(facts);
    metadata
}

pub fn capture_cargo_test_output_metadata(
    tool_name: &str,
    content: Option<&Value>,
    details: Option<&Value>,
) -> QACheckOutputMetadata {
    let extracted = extract_shell_tool_output_for_qa(tool_name, content, details);
    create_cargo_test_output_metadata(extracted.capture, extracted.output.as_deref())
}

fn pytest_summary_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    regex_once(&RE, r"^=+\s*(.*?)\s+in\s+[0-9]+(?:\.[0-9]+)?s\s*=+$")
}

fn pytest_summary_line(output: &str) -> Option<String> {
    let stripped = strip_ansi(Some(output))
        .unwrap_or_default()
        .replace('\r', "\n");
    for line in stripped.lines().rev() {
        if let Some(captures) = pytest_summary_regex().captures(line.trim()) {
            return captures.get(1).map(|value| value.as_str().to_owned());
        }
    }
    None
}

fn pytest_count(summary: &str, kind: &str) -> f64 {
    let pattern = format!("(?i)(?:^|[^a-z])([0-9]+){JS_REGEX_WHITESPACE}+{kind}(?-u:\\b)");
    Regex::new(&pattern)
        .ok()
        .and_then(|regex| {
            regex
                .captures(summary)
                .map(|captures| number(captures.get(1).unwrap().as_str()))
        })
        .unwrap_or(0.0)
}

/// Interpret pytest's final summary line exactly like the TypeScript metadata parser.
pub fn create_pytest_test_output_metadata(
    capture: QACheckOutputCapture,
    output: Option<&str>,
) -> QACheckOutputMetadata {
    let mut metadata = QACheckOutputMetadata {
        parser: "pytest-test-summary-v1",
        capture,
        facts: None,
    };
    if capture != QACheckOutputCapture::Complete || output.is_none() {
        return metadata;
    }
    let Some(summary) = pytest_summary_line(output.unwrap()) else {
        metadata.facts = Some(QACheckOutputFacts {
            zero_tests_indicator: true,
            ..QACheckOutputFacts::default()
        });
        return metadata;
    };
    let passed = pytest_count(&summary, "passed");
    let failed = pytest_count(&summary, "failed");
    let skipped = pytest_count(&summary, "skipped");
    let xfailed = pytest_count(&summary, "xfailed");
    let xpassed = pytest_count(&summary, "xpassed");
    let errors = pytest_count(&summary, "errors?");
    let mut facts = QACheckOutputFacts::default();
    if summary.to_lowercase().contains("no tests ran") {
        facts.zero_tests_indicator = true;
    } else if passed + failed + xfailed + xpassed + errors > 0.0 {
        facts.positive_execution = true;
    } else if skipped > 0.0 {
        facts.skipped_only_indicator = true;
    } else {
        facts.zero_tests_indicator = true;
    }
    metadata.facts = Some(facts);
    metadata
}

pub fn capture_pytest_test_output_metadata(
    tool_name: &str,
    content: Option<&Value>,
    details: Option<&Value>,
) -> QACheckOutputMetadata {
    let extracted = extract_shell_tool_output_for_qa(tool_name, content, details);
    create_pytest_test_output_metadata(extracted.capture, extracted.output.as_deref())
}

fn zero_test_facts() -> QACheckOutputFacts {
    QACheckOutputFacts {
        zero_tests_indicator: true,
        ..QACheckOutputFacts::default()
    }
}

/// Validate Go test JSON lines exactly like the TypeScript metadata parser.
pub fn create_go_test_output_metadata(
    capture: QACheckOutputCapture,
    output: Option<&str>,
) -> QACheckOutputMetadata {
    let mut metadata = QACheckOutputMetadata {
        parser: "go-test-json-v1",
        capture,
        facts: None,
    };
    if capture != QACheckOutputCapture::Complete || output.is_none() {
        return metadata;
    }
    let stripped = strip_ansi(output).unwrap_or_default().replace('\r', "\n");
    let lines: Vec<&str> = stripped
        .split('\n')
        .filter(|line| !line.trim().is_empty())
        .collect();
    if lines.is_empty() {
        metadata.facts = Some(zero_test_facts());
        return metadata;
    }
    let mut package_states: HashMap<String, bool> = HashMap::new();
    let mut test_states: HashMap<String, bool> = HashMap::new();
    let mut executed = 0_u32;
    let mut skipped = 0_u32;
    let mut valid = true;
    for line in lines {
        let Ok(event) = serde_json::from_str::<Value>(line.trim()) else {
            valid = false;
            break;
        };
        if !event.is_object() || event.get("Action").and_then(Value::as_str).is_none() {
            valid = false;
            break;
        }
        let action = event["Action"].as_str().unwrap();
        let package_name = event
            .get("Package")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty());
        let test_name = event
            .get("Test")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty());
        let Some(package_name) = package_name else {
            continue;
        };
        if test_name.is_none() {
            if action == "start" {
                if package_states.contains_key(package_name) {
                    valid = false;
                    break;
                }
                package_states.insert(package_name.to_owned(), false);
            } else if action == "pass" || action == "fail" || action == "skip" {
                if package_states.get(package_name) != Some(&false) {
                    valid = false;
                    break;
                }
                package_states.insert(package_name.to_owned(), true);
            }
            continue;
        }
        let key = format!("{package_name}\0{}", test_name.unwrap());
        if action == "run" {
            if test_states.contains_key(&key) {
                valid = false;
                break;
            }
            test_states.insert(key, false);
        } else if action == "pass" || action == "fail" || action == "skip" {
            if test_states.get(&key) != Some(&false) {
                valid = false;
                break;
            }
            test_states.insert(key, true);
            if action == "skip" {
                skipped += 1;
            } else {
                executed += 1;
            }
        }
    }
    if !valid
        || package_states.is_empty()
        || package_states.values().any(|finished| !finished)
        || test_states.values().any(|finished| !finished)
    {
        metadata.facts = Some(zero_test_facts());
        return metadata;
    }
    if executed > 0 {
        metadata.facts = Some(QACheckOutputFacts {
            positive_execution: true,
            ..QACheckOutputFacts::default()
        });
    } else if skipped > 0 {
        metadata.facts = Some(QACheckOutputFacts {
            skipped_only_indicator: true,
            ..QACheckOutputFacts::default()
        });
    } else {
        metadata.facts = Some(zero_test_facts());
    }
    metadata
}

pub fn capture_go_test_output_metadata(
    tool_name: &str,
    content: Option<&Value>,
    details: Option<&Value>,
) -> QACheckOutputMetadata {
    let extracted = extract_shell_tool_output_for_qa(tool_name, content, details);
    create_go_test_output_metadata(extracted.capture, extracted.output.as_deref())
}
