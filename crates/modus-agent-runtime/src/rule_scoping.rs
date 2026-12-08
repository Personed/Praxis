//! Pure project-rule scoping decisions: glob matching, intelligent descriptions,
//! and `.mdc` frontmatter parsing.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Map, Value};
use unicode_normalization::UnicodeNormalization;

use crate::js::{is_js_whitespace, ordered_keys, trim, utf16_len};

fn strip_edge_quotes(text: &str) -> String {
    let mut chars: Vec<char> = text.chars().collect();
    if matches!(chars.first(), Some('"' | '\'')) {
        chars.remove(0);
    }
    if matches!(chars.last(), Some('"' | '\'')) {
        chars.pop();
    }
    chars.into_iter().collect()
}

fn glob_patterns(value: &str) -> Vec<String> {
    let mut patterns = Vec::new();
    let mut current = String::new();
    let mut brace_depth = 0usize;
    for character in value.chars() {
        if character == '{' {
            brace_depth += 1;
        }
        if character == '}' {
            brace_depth = brace_depth.saturating_sub(1);
        }
        if (character == ',' || character == '\n') && brace_depth == 0 {
            let item = trim(&current);
            if !item.is_empty() {
                patterns.push(strip_edge_quotes(item));
            }
            current.clear();
            continue;
        }
        current.push(character);
    }
    let item = trim(&current);
    if !item.is_empty() {
        patterns.push(strip_edge_quotes(item));
    }
    patterns
}

fn find_brace_group(pattern: &str) -> Option<(usize, usize)> {
    let bytes = pattern.as_bytes();
    for open in 0..bytes.len() {
        if bytes[open] != b'{' {
            continue;
        }
        let mut cursor = open + 1;
        while cursor < bytes.len() {
            if bytes[cursor] == b'{' {
                break;
            }
            if bytes[cursor] == b'}' {
                if cursor > open + 1 {
                    return Some((open, cursor));
                }
                break;
            }
            cursor += 1;
        }
    }
    None
}

fn expand_brace_patterns(pattern: &str, limit: usize) -> Vec<String> {
    let Some((open, close)) = find_brace_group(pattern) else {
        return vec![pattern.to_owned()];
    };
    if limit == 0 {
        return vec![pattern.to_owned()];
    }
    let alternatives: Vec<&str> = pattern[open + 1..close].split(',').map(trim).collect();
    if alternatives.len() < 2 {
        return vec![pattern.to_owned()];
    }
    let mut expanded = Vec::new();
    for alternative in alternatives {
        for suffix in expand_brace_patterns(&pattern[close + 1..], limit) {
            expanded.push(format!("{}{}{}", &pattern[..open], alternative, suffix));
            if expanded.len() >= limit {
                return expanded;
            }
        }
    }
    expanded
}

#[derive(Clone, Copy, Debug)]
enum GlobToken {
    Literal(u16),
    DotStar,
    NonSlashStar,
    NonSlashOne,
    OptionalDotStarSlash,
}

fn is_surrogate(unit: u16) -> bool {
    (0xD800..=0xDFFF).contains(&unit)
}

/// Canonicalization of a non-`u` JavaScript regex character. This is Unicode
/// uppercase, except that multi-unit expansions and non-ASCII characters that
/// uppercase into ASCII are left unchanged.
fn canonicalize_nonunicode_regex_unit(unit: u16) -> u16 {
    if is_surrogate(unit) {
        return unit;
    }
    let Some(character) = char::from_u32(u32::from(unit)) else {
        return unit;
    };
    let mut uppercase = character.to_uppercase();
    let Some(converted) = uppercase.next() else {
        return unit;
    };
    if uppercase.next().is_some() {
        return unit;
    }
    if converted.len_utf16() != 1 {
        return unit;
    }
    let mut encoded = [0u16; 1];
    let converted_unit = converted.encode_utf16(&mut encoded)[0];
    if u32::from(unit) >= 128 && u32::from(converted_unit) < 128 {
        return unit;
    }
    converted_unit
}

fn compile_glob(pattern: &str) -> Option<Vec<GlobToken>> {
    let normalized = pattern.replace('\\', "/");
    let normalized = normalized.trim_start_matches('/');
    if normalized.is_empty() || normalized.contains('\0') {
        return None;
    }
    let units: Vec<u16> = normalized.encode_utf16().collect();
    let mut tokens = Vec::new();
    let mut index = 0;
    while index < units.len() {
        let unit = units[index];
        if unit == u16::from(b'*') {
            if units.get(index + 1) == Some(&u16::from(b'*')) {
                if units.get(index + 2) == Some(&u16::from(b'/')) {
                    tokens.push(GlobToken::OptionalDotStarSlash);
                    index += 3;
                } else {
                    tokens.push(GlobToken::DotStar);
                    index += 2;
                }
            } else {
                tokens.push(GlobToken::NonSlashStar);
                index += 1;
            }
        } else if unit == u16::from(b'?') {
            tokens.push(GlobToken::NonSlashOne);
            index += 1;
        } else {
            tokens.push(GlobToken::Literal(canonicalize_nonunicode_regex_unit(unit)));
            index += 1;
        }
    }
    Some(tokens)
}

fn is_line_terminator_unit(unit: u16) -> bool {
    matches!(unit, 0x000A | 0x000D | 0x2028 | 0x2029)
}

fn dot_matches(unit: u16) -> bool {
    !is_line_terminator_unit(unit)
}

fn glob_match_from(
    tokens: &[GlobToken],
    token_index: usize,
    input: &[u16],
    input_index: usize,
    memo: &mut [Vec<Option<bool>>],
) -> bool {
    if token_index == tokens.len() {
        return input_index == input.len();
    }
    if let Some(value) = memo[token_index][input_index] {
        return value;
    }
    let result = match tokens[token_index] {
        GlobToken::Literal(unit) => {
            input_index < input.len()
                && canonicalize_nonunicode_regex_unit(input[input_index]) == unit
                && glob_match_from(tokens, token_index + 1, input, input_index + 1, memo)
        }
        GlobToken::NonSlashOne => {
            input_index < input.len()
                && input[input_index] != u16::from(b'/')
                && glob_match_from(tokens, token_index + 1, input, input_index + 1, memo)
        }
        GlobToken::NonSlashStar => (input_index..=input.len()).any(|end| {
            input[input_index..end]
                .iter()
                .all(|unit| *unit != u16::from(b'/'))
                && glob_match_from(tokens, token_index + 1, input, end, memo)
        }),
        GlobToken::DotStar => (input_index..=input.len()).any(|end| {
            input[input_index..end]
                .iter()
                .all(|unit| dot_matches(*unit))
                && glob_match_from(tokens, token_index + 1, input, end, memo)
        }),
        GlobToken::OptionalDotStarSlash => {
            glob_match_from(tokens, token_index + 1, input, input_index, memo)
                || (input_index..input.len()).any(|slash| {
                    input[slash] == u16::from(b'/')
                        && input[input_index..slash]
                            .iter()
                            .all(|unit| dot_matches(*unit))
                        && glob_match_from(tokens, token_index + 1, input, slash + 1, memo)
                })
        }
    };
    memo[token_index][input_index] = Some(result);
    result
}

fn glob_regexp_matches(pattern: &str, path: &str) -> bool {
    let Some(tokens) = compile_glob(pattern) else {
        return false;
    };
    let input: Vec<u16> = path.encode_utf16().collect();
    let mut memo = vec![vec![None; input.len() + 1]; tokens.len() + 1];
    glob_match_from(&tokens, 0, &input, 0, &mut memo)
}

/// Match Cursor-style comma/newline-separated glob patterns exactly like the TypeScript helper.
pub fn rule_glob_matches(patterns: &str, workspace_relative_path: &str) -> bool {
    let path = workspace_relative_path.replace('\\', "/");
    let path = path.trim_start_matches('/');
    glob_patterns(patterns).iter().any(|pattern| {
        let portable = if pattern.contains('/') {
            pattern.clone()
        } else {
            format!("**/{pattern}")
        };
        expand_brace_patterns(&portable, 32)
            .iter()
            .any(|expanded| glob_regexp_matches(expanded, path))
    })
}

fn meaningful_terms_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[\p{L}\p{N}_-]{3,}").unwrap())
}

fn meaningful_terms(value: &str) -> Vec<String> {
    const STOPWORDS: &[&str] = &[
        "the", "and", "for", "with", "when", "use", "this", "that", "para", "com", "uma", "quando",
        "usar",
    ];
    let normalized: String = value.nfkc().collect::<String>().to_lowercase();
    let mut terms = Vec::new();
    for item in meaningful_terms_regex().find_iter(&normalized) {
        let term = item.as_str();
        if !STOPWORDS.contains(&term) && !terms.iter().any(|seen| seen == term) {
            terms.push(term.to_owned());
        }
    }
    terms
}

/// Apply the two-overlap / one-long-term intelligent rule heuristic.
pub fn intelligent_rule_applies(description: &str, query: &str) -> bool {
    let rule_terms = meaningful_terms(description);
    let query_terms = meaningful_terms(query);
    let overlap: Vec<&String> = rule_terms
        .iter()
        .filter(|term| query_terms.iter().any(|query| query == *term))
        .collect();
    overlap.len() >= 2 || overlap.iter().any(|term| utf16_len(term) >= 8)
}

fn frontmatter_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?s)^---\r?\n([\s\S]*?)\r?\n---\r?\n?").unwrap())
}

fn split_lines(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut lines = Vec::new();
    let mut start = 0;
    for index in 0..bytes.len() {
        if bytes[index] != b'\n' {
            continue;
        }
        let end = if index > start && bytes[index - 1] == b'\r' {
            index - 1
        } else {
            index
        };
        lines.push(&text[start..end]);
        start = index + 1;
    }
    lines.push(&text[start..]);
    lines
}

fn is_js_line_terminator(character: char) -> bool {
    matches!(character, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn list_item_value(line: &str) -> Option<&str> {
    let mut position = 0;
    for (index, character) in line.char_indices() {
        if !is_js_whitespace(character) {
            position = index;
            break;
        }
        position = index + character.len_utf8();
    }
    if line.as_bytes().get(position) != Some(&b'-') {
        return None;
    }
    position += 1;
    let whitespace_start = position;
    while position < line.len() {
        let character = line[position..].chars().next()?;
        if !is_js_whitespace(character) {
            break;
        }
        position += character.len_utf8();
    }
    if position == whitespace_start {
        return None;
    }
    let value = &line[position..];
    if value.is_empty() || value.chars().any(is_js_line_terminator) {
        return None;
    }
    Some(value)
}

fn upsert_data(data: &mut Map<String, Value>, key: &str, value: String) {
    data.insert(key.to_owned(), Value::String(value));
}

fn reorder_data_keys(data: &Map<String, Value>) -> Map<String, Value> {
    let keys: Vec<String> = ordered_keys(data).into_iter().cloned().collect();
    let mut reordered = Map::new();
    for key in keys {
        if let Some(value) = data.get(&key) {
            reordered.insert(key, value.clone());
        }
    }
    reordered
}

/// Parsed `.mdc` frontmatter, preserving JavaScript object key order.
#[derive(Clone, Debug, PartialEq)]
pub struct ParsedMdcFrontmatter {
    pub data: Map<String, Value>,
    pub body: String,
}

/// Minimal `.mdc` frontmatter parser (string/boolean scalars only).
pub fn parse_mdc_frontmatter(text: &str) -> ParsedMdcFrontmatter {
    let Some(captures) = frontmatter_regex().captures(text) else {
        return ParsedMdcFrontmatter {
            data: Map::new(),
            body: text.to_owned(),
        };
    };
    let mut data = Map::new();
    let mut pending_key = String::new();
    for line in split_lines(captures.get(1).map_or("", |capture| capture.as_str())) {
        if let Some(item) = list_item_value(line)
            && !pending_key.is_empty()
        {
            let value = strip_edge_quotes(trim(item));
            let existing = data
                .get(&pending_key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let combined = if existing.is_empty() {
                value
            } else {
                format!("{existing},{value}")
            };
            upsert_data(&mut data, &pending_key, combined);
            continue;
        }
        let Some(separator) = line.find(':') else {
            pending_key.clear();
            continue;
        };
        if separator == 0 {
            pending_key.clear();
            continue;
        }
        let key = trim(&line[..separator]);
        let value = strip_edge_quotes(trim(&line[separator + 1..]));
        if !key.is_empty() {
            let stored = if value.starts_with('[') && value.ends_with(']') && value.len() >= 2 {
                value[1..value.len() - 1].to_owned()
            } else {
                value.clone()
            };
            upsert_data(&mut data, key, stored);
            pending_key = if value.is_empty() {
                key.to_owned()
            } else {
                String::new()
            };
        }
    }
    ParsedMdcFrontmatter {
        data: reorder_data_keys(&data),
        body: text[captures.get(0).unwrap().end()..].to_owned(),
    }
}
