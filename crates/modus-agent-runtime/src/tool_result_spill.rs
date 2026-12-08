//! Pure tool-result spill policy and model-facing preview decisions.
//!
//! The preview mirrors Node's observed `toLocaleString()` output in the current
//! production runtime (en-US grouping). ECMAScript leaves that formatting
//! locale-dependent, so this is verifier evidence for activation parity rather
//! than a locale-independent contract.

use serde_json::{Map, Value};

use crate::js::{number_to_string, number_value, utf16_len};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ToolResultPolicy {
    pub spill_threshold_bytes: f64,
    pub max_inline_lines: f64,
    pub preview_head_lines: f64,
    pub preview_tail_lines: f64,
    pub preview_head_chars: f64,
    pub preview_tail_chars: f64,
}

impl ToolResultPolicy {
    fn apply_patch(&mut self, patch: &ToolResultPolicyPatch) {
        if let Some(value) = patch.spill_threshold_bytes {
            self.spill_threshold_bytes = value;
        }
        if let Some(value) = patch.max_inline_lines {
            self.max_inline_lines = value;
        }
        if let Some(value) = patch.preview_head_lines {
            self.preview_head_lines = value;
        }
        if let Some(value) = patch.preview_tail_lines {
            self.preview_tail_lines = value;
        }
        if let Some(value) = patch.preview_head_chars {
            self.preview_head_chars = value;
        }
        if let Some(value) = patch.preview_tail_chars {
            self.preview_tail_chars = value;
        }
    }

    pub fn to_json(&self) -> Value {
        let mut object = Map::new();
        object.insert(
            "spillThresholdBytes".to_owned(),
            number_value(self.spill_threshold_bytes),
        );
        object.insert(
            "maxInlineLines".to_owned(),
            number_value(self.max_inline_lines),
        );
        object.insert(
            "previewHeadLines".to_owned(),
            number_value(self.preview_head_lines),
        );
        object.insert(
            "previewTailLines".to_owned(),
            number_value(self.preview_tail_lines),
        );
        object.insert(
            "previewHeadChars".to_owned(),
            number_value(self.preview_head_chars),
        );
        object.insert(
            "previewTailChars".to_owned(),
            number_value(self.preview_tail_chars),
        );
        Value::Object(object)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ToolResultPolicyPatch {
    pub spill_threshold_bytes: Option<f64>,
    pub max_inline_lines: Option<f64>,
    pub preview_head_lines: Option<f64>,
    pub preview_tail_lines: Option<f64>,
    pub preview_head_chars: Option<f64>,
    pub preview_tail_chars: Option<f64>,
}

pub const DEFAULT_TOOL_RESULT_POLICY: ToolResultPolicy = ToolResultPolicy {
    spill_threshold_bytes: 20.0 * 1024.0,
    max_inline_lines: 300.0,
    preview_head_lines: 40.0,
    preview_tail_lines: 40.0,
    preview_head_chars: 1000.0,
    preview_tail_chars: 1000.0,
};

fn tool_specific_policy(tool_name: &str) -> ToolResultPolicyPatch {
    let mut patch = ToolResultPolicyPatch::default();
    match tool_name {
        "browser_events" => {
            patch.spill_threshold_bytes = Some(10.0 * 1024.0);
            patch.max_inline_lines = Some(150.0);
        }
        "fast_codebase" => {
            patch.spill_threshold_bytes = Some(15.0 * 1024.0);
            patch.max_inline_lines = Some(200.0);
        }
        "bash" | "terminal_run" | "grep" => {
            patch.spill_threshold_bytes = Some(20.0 * 1024.0);
            patch.max_inline_lines = Some(250.0);
        }
        "read" | "view_file" => {
            patch.spill_threshold_bytes = Some(30.0 * 1024.0);
            patch.max_inline_lines = Some(500.0);
        }
        _ => {}
    }
    patch
}

pub fn effective_tool_result_policy(
    tool_name: &str,
    custom_policy: Option<ToolResultPolicyPatch>,
) -> ToolResultPolicy {
    let mut policy = DEFAULT_TOOL_RESULT_POLICY;
    policy.apply_patch(&tool_specific_policy(tool_name));
    if let Some(custom) = custom_policy {
        policy.apply_patch(&custom);
    }
    policy
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolSpillReason {
    ByteLimitExceeded,
    LineLimitExceeded,
}

impl ToolSpillReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ByteLimitExceeded => "byte_limit_exceeded",
            Self::LineLimitExceeded => "line_limit_exceeded",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ToolSpillEvaluation {
    pub should_spill: bool,
    pub reason: Option<ToolSpillReason>,
    pub size_bytes: usize,
    pub line_count: usize,
    pub policy: ToolResultPolicy,
}

/// Evaluate byte/line spill admission without touching storage or feature flags.
pub fn evaluate_tool_spill(
    tool_name: &str,
    output: &str,
    custom_policy: Option<ToolResultPolicyPatch>,
) -> ToolSpillEvaluation {
    let policy = effective_tool_result_policy(tool_name, custom_policy);
    let size_bytes = output.len();
    let line_count = 1 + output
        .chars()
        .filter(|character| *character == '\n')
        .count();

    if (size_bytes as f64) > policy.spill_threshold_bytes {
        return ToolSpillEvaluation {
            should_spill: true,
            reason: Some(ToolSpillReason::ByteLimitExceeded),
            size_bytes,
            line_count,
            policy,
        };
    }
    if (line_count as f64) > policy.max_inline_lines {
        return ToolSpillEvaluation {
            should_spill: true,
            reason: Some(ToolSpillReason::LineLimitExceeded),
            size_bytes,
            line_count,
            policy,
        };
    }
    ToolSpillEvaluation {
        should_spill: false,
        reason: None,
        size_bytes,
        line_count,
        policy,
    }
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

fn relative_slice_index(len: usize, value: f64) -> usize {
    let integer = to_integer_or_infinity(value);
    if integer < 0.0 {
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
    }
}

fn js_slice_bounds(len: usize, start: Option<f64>, end: Option<f64>) -> (usize, usize) {
    let from = relative_slice_index(len, start.unwrap_or(0.0));
    let final_index = end.map_or(len, |value| relative_slice_index(len, value));
    if from < final_index {
        (from, final_index)
    } else {
        (0, 0)
    }
}

fn slice_lines(lines: &[&str], start: Option<f64>, end: Option<f64>) -> Vec<String> {
    let (from, final_index) = js_slice_bounds(lines.len(), start, end);
    lines[from..final_index]
        .iter()
        .map(|line| (*line).to_owned())
        .collect()
}

/// `String.prototype.slice` over UTF-16 units. JavaScript can expose a lone
/// surrogate when a slice bisects a pair; Rust strings cannot, so the same
/// position becomes U+FFFD.
fn utf16_slice(text: &str, start: Option<f64>, end: Option<f64>) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let (from, final_index) = js_slice_bounds(units.len(), start, end);
    String::from_utf16_lossy(&units[from..final_index])
}

fn bounded_utf8(value: &str, max_bytes: usize) -> String {
    let mut result = String::new();
    let mut used_bytes = 0;
    for character in value.chars() {
        let bytes = character.len_utf8();
        if used_bytes + bytes > max_bytes {
            break;
        }
        result.push(character);
        used_bytes += bytes;
    }
    result
}

fn expand_decimal(text: &str) -> String {
    let (base, exponent) = text.split_once('e').map_or((text, 0), |(base, exponent)| {
        (base, exponent.parse::<i32>().unwrap_or(0))
    });
    let negative = base.starts_with('-');
    let unsigned = base.strip_prefix('-').unwrap_or(base);
    let (integer, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    let digits = format!("{integer}{fraction}");
    let point = integer.len() as i32 + exponent;
    let mut expanded = String::new();
    if point <= 0 {
        expanded.push_str("0.");
        expanded.push_str(&"0".repeat((-point) as usize));
        expanded.push_str(&digits);
    } else if point as usize >= digits.len() {
        expanded.push_str(&digits);
        expanded.push_str(&"0".repeat(point as usize - digits.len()));
    } else {
        expanded.push_str(&digits[..point as usize]);
        expanded.push('.');
        expanded.push_str(&digits[point as usize..]);
    }
    if negative {
        format!("-{expanded}")
    } else {
        expanded
    }
}

fn increment_decimal_integer(text: &mut String) {
    let mut bytes = text.clone().into_bytes();
    let mut index = bytes.len();
    loop {
        if index == 0 {
            bytes.insert(0, b'1');
            break;
        }
        index -= 1;
        if bytes[index] != b'9' {
            bytes[index] += 1;
            break;
        }
        bytes[index] = b'0';
    }
    *text = String::from_utf8(bytes).unwrap();
}

fn increment_decimal_fraction(text: &mut String) -> bool {
    let mut bytes = text.clone().into_bytes();
    let mut index = bytes.len();
    loop {
        if index == 0 {
            *text = String::from_utf8(bytes).unwrap();
            return true;
        }
        index -= 1;
        if bytes[index] != b'9' {
            bytes[index] += 1;
            *text = String::from_utf8(bytes).unwrap();
            return false;
        }
        bytes[index] = b'0';
    }
}

fn group_integer_digits(integer: &str) -> String {
    let mut grouped = String::new();
    for (index, character) in integer.chars().enumerate() {
        if index > 0 && (integer.len() - index).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(character);
    }
    grouped
}

/// Node/V8 `number.toLocaleString()` as observed for this runtime's default
/// en-US locale: comma grouping, at most three fractional digits, no forced
/// trailing zeros, `∞` for infinity and `NaN` for NaN.
fn js_locale_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_owned();
    }
    if value.is_infinite() {
        return if value > 0.0 { "∞" } else { "-∞" }.to_owned();
    }
    if value == 0.0 {
        return "0".to_owned();
    }
    let negative = value.is_sign_negative();
    let absolute = if negative { -value } else { value };
    let expanded = expand_decimal(&number_to_string(absolute));
    let (integer_part, fraction_part) = expanded.split_once('.').unwrap_or((expanded.as_str(), ""));
    let mut integer = integer_part.to_owned();
    let mut fraction = if fraction_part.len() > 3 {
        let mut rounded = fraction_part[..3].to_owned();
        if fraction_part.as_bytes()[3] >= b'5' && increment_decimal_fraction(&mut rounded) {
            increment_decimal_integer(&mut integer);
        }
        rounded
    } else {
        fraction_part.to_owned()
    };
    while fraction.ends_with('0') {
        fraction.pop();
    }
    let mut output = group_integer_digits(&integer);
    if !fraction.is_empty() {
        output.push('.');
        output.push_str(&fraction);
    }
    if negative {
        format!("-{output}")
    } else {
        output
    }
}

pub struct SpillPreviewInput<'a> {
    pub id: &'a str,
    pub size_bytes: u64,
    pub full_content: &'a str,
}

const MAX_PREVIEW_SECTION_BYTES: usize = 2 * 1024;

/// Generate the same bounded model-facing spill preview as the TypeScript helper.
pub fn generate_spill_preview(spill: &SpillPreviewInput<'_>, policy: &ToolResultPolicy) -> String {
    let lines: Vec<&str> = spill.full_content.split('\n').collect();
    let total_lines = lines.len();
    let token_estimate = (spill.size_bytes as f64 / 4.0).ceil();

    if (total_lines as f64) > policy.preview_head_lines + policy.preview_tail_lines {
        let head_lines = slice_lines(&lines, Some(0.0), Some(policy.preview_head_lines)).join("\n");
        let tail_lines = slice_lines(&lines, Some(-policy.preview_tail_lines), None).join("\n");
        let head = bounded_utf8(&head_lines, MAX_PREVIEW_SECTION_BYTES);
        let tail = bounded_utf8(&tail_lines, MAX_PREVIEW_SECTION_BYTES);
        let omitted = total_lines as f64 - policy.preview_head_lines - policy.preview_tail_lines;
        return format!(
            "[Large output spilled: {} bytes (about {} estimated tokens), {} lines]\n--- Output Preview (first {} lines) ---\n{}\n\n[... {} lines omitted ...]\n\n--- Output Preview (last {} lines) ---\n{}\n--------------------------------------------------------\n[Full output saved with ID: \"{}\". Retrieve using retrieve_spilled_tool_result(spill_id: \"{}\", offset_line: 0, limit_lines: 100, max_bytes: 16384)]",
            js_locale_string(spill.size_bytes as f64),
            js_locale_string(token_estimate),
            js_locale_string(total_lines as f64),
            number_to_string(policy.preview_head_lines),
            head,
            js_locale_string(omitted),
            number_to_string(policy.preview_tail_lines),
            tail,
            spill.id,
            spill.id,
        );
    }

    let head_source = utf16_slice(
        spill.full_content,
        Some(0.0),
        Some(policy.preview_head_chars),
    );
    let tail_source = utf16_slice(spill.full_content, Some(-policy.preview_tail_chars), None);
    let head_chars = bounded_utf8(&head_source, MAX_PREVIEW_SECTION_BYTES);
    let tail_chars = bounded_utf8(&tail_source, MAX_PREVIEW_SECTION_BYTES);
    let omitted_chars = utf16_len(spill.full_content) as f64
        - policy.preview_head_chars
        - policy.preview_tail_chars;

    format!(
        "[Large output spilled: {} bytes (about {} estimated tokens), {} lines]\n--- Output Preview (first {} chars) ---\n{}\n\n[... {} characters omitted ...]\n\n--- Output Preview (last {} chars) ---\n{}\n--------------------------------------------------------\n[Full output saved with ID: \"{}\". Retrieve using retrieve_spilled_tool_result(spill_id: \"{}\", offset_byte: 0, max_bytes: 16384)]",
        js_locale_string(spill.size_bytes as f64),
        js_locale_string(token_estimate),
        number_to_string(total_lines as f64),
        number_to_string(policy.preview_head_chars),
        head_chars,
        js_locale_string(omitted_chars),
        number_to_string(policy.preview_tail_chars),
        tail_chars,
        spill.id,
        spill.id,
    )
}
