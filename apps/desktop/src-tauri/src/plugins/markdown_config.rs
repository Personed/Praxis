use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum FrontmatterValue {
    Scalar(String),
    List(Vec<String>),
}

fn is_block_scalar_marker(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if first != '|' && first != '>' {
        return false;
    }
    matches!(
        (chars.next(), chars.next()),
        (None, None) | (Some('+' | '-'), None)
    )
}

fn unquote(value: &str) -> String {
    let double = value.starts_with('"') && value.ends_with('"');
    let single = value.starts_with('\'') && value.ends_with('\'');
    if !double && !single {
        return value.to_string();
    }
    if value.len() <= 1 {
        return String::new();
    }
    value[1..value.len() - 1].to_string()
}

fn drop_chars(value: &str, count: usize) -> String {
    value.chars().skip(count).collect()
}

fn collect_indented_block(lines: &[String], start_index: usize) -> (Vec<String>, usize) {
    let mut collected = Vec::new();
    let mut min_indent: Option<usize> = None;
    let mut index = start_index;

    while index < lines.len() {
        let raw = &lines[index];
        if raw.trim().is_empty() {
            if !collected.is_empty() {
                collected.push(String::new());
            }
            index += 1;
            continue;
        }
        let indent = raw
            .chars()
            .take_while(|character| character.is_whitespace())
            .count();
        if indent == 0 {
            break;
        }
        min_indent = Some(min_indent.map_or(indent, |current| current.min(indent)));
        collected.push(raw.trim_end().to_string());
        index += 1;
    }

    let indent = min_indent.unwrap_or(0);
    (
        collected
            .into_iter()
            .map(|line| {
                if line.is_empty() {
                    line
                } else {
                    drop_chars(&line, indent)
                }
            })
            .collect(),
        index,
    )
}

fn fold_block_scalar(lines: &[String]) -> String {
    let joined = lines.join("\n");
    let mut paragraphs: Vec<String> = Vec::new();
    let mut current = String::new();
    for line in joined.split('\n') {
        if line.is_empty() {
            if !current.is_empty() {
                paragraphs.push(current);
                current = String::new();
            }
        } else {
            if !current.is_empty() {
                current.push('\n');
            }
            current.push_str(line);
        }
    }
    if !current.is_empty() {
        paragraphs.push(current);
    }
    paragraphs
        .into_iter()
        .map(|paragraph| paragraph.replace('\n', " "))
        .collect::<Vec<_>>()
        .join("\n\n")
        .trim()
        .to_string()
}

pub(crate) fn fold_plain_scalar(lines: &[String]) -> String {
    lines
        .iter()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn parse_list_item(line: &str) -> Option<&str> {
    let without_indent = line.trim_start();
    let rest = without_indent.strip_prefix('-')?;
    if rest
        .chars()
        .next()
        .is_some_and(|character| character.is_whitespace())
    {
        Some(rest.trim_start())
    } else {
        None
    }
}

fn parse_key_value(line: &str) -> Option<(String, String)> {
    let mut key_end = 0;
    for character in line.chars() {
        if character.is_ascii_alphanumeric() || character == '_' || character == '-' {
            key_end += character.len_utf8();
        } else {
            break;
        }
    }
    if key_end == 0 {
        return None;
    }
    let mut index = key_end;
    while line[index..]
        .chars()
        .next()
        .is_some_and(|character| character.is_whitespace())
    {
        index += line[index..].chars().next()?.len_utf8();
    }
    if !line[index..].starts_with(':') {
        return None;
    }
    index += 1;
    while line[index..]
        .chars()
        .next()
        .is_some_and(|character| character.is_whitespace())
    {
        index += line[index..].chars().next()?.len_utf8();
    }
    Some((
        line[..key_end].to_lowercase(),
        line[index..].trim().to_string(),
    ))
}

fn parse_frontmatter_block(block: &str, body: &str) -> (HashMap<String, FrontmatterValue>, String) {
    let lines: Vec<String> = block
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line).to_string())
        .collect();
    let mut data: HashMap<String, FrontmatterValue> = HashMap::new();
    let mut pending_key: Option<String> = None;
    let mut index = 0;

    while index < lines.len() {
        let raw = &lines[index];
        let line = raw.trim_end();
        if line.trim().is_empty() {
            index += 1;
            continue;
        }

        if let (Some(item), Some(key)) = (parse_list_item(line), pending_key.clone()) {
            let value = unquote(item);
            match data.get_mut(&key) {
                Some(FrontmatterValue::List(items)) => items.push(value),
                _ => {
                    data.insert(key, FrontmatterValue::List(vec![value]));
                }
            }
            index += 1;
            continue;
        }

        let Some((key, rest)) = parse_key_value(line) else {
            index += 1;
            continue;
        };

        if is_block_scalar_marker(&rest) {
            let (scalar, next_index) = collect_indented_block(&lines, index + 1);
            let value = if rest.starts_with('>') {
                fold_block_scalar(&scalar)
            } else {
                scalar.join("\n").trim().to_string()
            };
            data.insert(key, FrontmatterValue::Scalar(value));
            pending_key = None;
            index = next_index;
            continue;
        }

        if rest.is_empty() {
            let (scalar, next_index) = collect_indented_block(&lines, index + 1);
            let has_list_item = scalar.iter().any(|item| parse_list_item(item).is_some());
            if !scalar.is_empty() && !has_list_item {
                data.insert(key, FrontmatterValue::Scalar(fold_plain_scalar(&scalar)));
                pending_key = None;
                index = next_index;
                continue;
            }
            pending_key = Some(key.clone());
            data.insert(key, FrontmatterValue::List(Vec::new()));
            index += 1;
            continue;
        }

        pending_key = None;
        if rest.starts_with('[') && rest.ends_with(']') {
            let items = rest[1..rest.len() - 1]
                .split(',')
                .map(|item| unquote(item.trim()))
                .filter(|item| !item.is_empty())
                .collect::<Vec<_>>();
            data.insert(key, FrontmatterValue::List(items));
        } else {
            data.insert(key, FrontmatterValue::Scalar(unquote(&rest)));
        }
        index += 1;
    }

    (data, body.trim().to_string())
}

pub(crate) fn parse_frontmatter(text: &str) -> (HashMap<String, FrontmatterValue>, String) {
    let stripped = text.strip_prefix('\u{feff}').unwrap_or(text);
    let first_len = if stripped.starts_with("---\r\n") {
        5
    } else if stripped.starts_with("---\n") {
        4
    } else {
        return (HashMap::new(), stripped.to_string());
    };

    let mut offset = first_len;
    for line in stripped[first_len..].split_inclusive('\n') {
        let content = line.trim_end_matches(['\r', '\n']);
        if content == "---" && offset > first_len {
            let block = &stripped[first_len..offset];
            let body = &stripped[offset + line.len()..];
            return parse_frontmatter_block(block, body);
        }
        offset += line.len();
    }
    (HashMap::new(), stripped.to_string())
}

pub(crate) fn scalar<'a>(data: &'a HashMap<String, FrontmatterValue>, key: &str) -> Option<&'a str> {
    match data.get(key) {
        Some(FrontmatterValue::Scalar(value)) => Some(value.as_str()),
        _ => None,
    }
}

pub(crate) fn string_array(data: &HashMap<String, FrontmatterValue>, key: &str) -> Option<Vec<String>> {
    match data.get(key) {
        Some(FrontmatterValue::List(items)) => {
            let items = items
                .iter()
                .filter(|item| !item.trim().is_empty())
                .cloned()
                .collect::<Vec<_>>();
            (!items.is_empty()).then_some(items)
        }
        Some(FrontmatterValue::Scalar(value)) if !value.trim().is_empty() => {
            let items = value
                .split(',')
                .map(|item| item.trim().to_string())
                .filter(|item| !item.is_empty())
                .collect::<Vec<_>>();
            (!items.is_empty()).then_some(items)
        }
        _ => None,
    }
}

pub(crate) fn boolean_value(data: &HashMap<String, FrontmatterValue>, key: &str, fallback: bool) -> bool {
    let Some(value) = scalar(data, key) else {
        return fallback;
    };
    match value.trim().to_lowercase().as_str() {
        "true" => true,
        "false" => false,
        _ => fallback,
    }
}

pub(crate) fn normalize_skill_name(name: &str) -> String {
    let lowered = name.trim().to_lowercase();
    let mut normalized = String::new();
    let mut in_separator = false;
    for character in lowered.chars() {
        if character.is_ascii_alphanumeric() {
            normalized.push(character);
            in_separator = false;
        } else if !in_separator {
            normalized.push('-');
            in_separator = true;
        }
    }
    normalized.trim_matches('-').to_string()
}

fn truncate_utf16(value: &str, limit: usize) -> String {
    let mut used = 0;
    let mut end = value.len();
    for (index, character) in value.char_indices() {
        let width = character.len_utf16();
        if used + width > limit {
            end = index;
            break;
        }
        used += width;
    }
    value[..end].to_string()
}

pub(crate) fn first_non_heading_line(body: &str) -> Option<String> {
    for line in body.split('\n') {
        let trimmed = line.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            let mut value = truncate_utf16(trimmed, 197);
            if trimmed.encode_utf16().count() > 200 {
                value.push('…');
            }
            return Some(value);
        }
    }
    None
}
