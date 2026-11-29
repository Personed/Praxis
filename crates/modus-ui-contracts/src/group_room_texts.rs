use std::sync::OnceLock;

use serde_json::{Map, Value, json};

use crate::{fill_catalog_text, group_status_label, resolve_group_room_locale};

static GROUP_TEXT_EN: OnceLock<Value> = OnceLock::new();
static GROUP_TEXT_PT: OnceLock<Value> = OnceLock::new();
static GROUP_TEXT_ZH: OnceLock<Value> = OnceLock::new();
static FILES_TEXT_EN: OnceLock<Value> = OnceLock::new();
static FILES_TEXT_PT: OnceLock<Value> = OnceLock::new();
static FILES_TEXT_ZH: OnceLock<Value> = OnceLock::new();

fn catalog(slot: &'static OnceLock<Value>, json: &str) -> &'static Value {
    slot.get_or_init(|| serde_json::from_str(json).expect("embedded group room catalog"))
}

fn group_catalog(locale: Option<&str>) -> &'static Value {
    match resolve_group_room_locale(locale) {
        "pt" => catalog(
            &GROUP_TEXT_PT,
            include_str!("catalogs/group_room_text_pt.json"),
        ),
        "zh" => catalog(
            &GROUP_TEXT_ZH,
            include_str!("catalogs/group_room_text_zh.json"),
        ),
        _ => catalog(
            &GROUP_TEXT_EN,
            include_str!("catalogs/group_room_text_en.json"),
        ),
    }
}

fn files_catalog(locale: Option<&str>) -> &'static Value {
    match resolve_group_room_locale(locale) {
        "pt" => catalog(
            &FILES_TEXT_PT,
            include_str!("catalogs/files_search_text_pt.json"),
        ),
        "zh" => catalog(
            &FILES_TEXT_ZH,
            include_str!("catalogs/files_search_text_zh.json"),
        ),
        _ => catalog(
            &FILES_TEXT_EN,
            include_str!("catalogs/files_search_text_en.json"),
        ),
    }
}

fn catalog_text(table: &Value, key: &str, vars: Option<&Value>) -> String {
    let template = table.get(key).and_then(Value::as_str).unwrap_or(key);
    fill_catalog_text(template, vars)
}

pub(crate) fn group_text_key_exists(key: &str) -> bool {
    catalog(
        &GROUP_TEXT_EN,
        include_str!("catalogs/group_room_text_en.json"),
    )
    .get(key)
    .is_some()
}

pub fn group_text(key: &str, locale: Option<&str>, vars: Option<&Value>) -> String {
    catalog_text(group_catalog(locale), key, vars)
}

fn merged_count_vars(count: i64, vars: Option<&Value>) -> Value {
    let mut merged = Map::new();
    merged.insert("count".to_string(), Value::from(count));
    if let Some(values) = vars.and_then(Value::as_object) {
        for (name, value) in values {
            merged.insert(name.clone(), value.clone());
        }
    }
    Value::Object(merged)
}

pub fn group_plural_text(
    base: &str,
    count: i64,
    locale: Option<&str>,
    vars: Option<&Value>,
) -> String {
    let suffix = if count == 1 { "one" } else { "other" };
    group_text(
        &format!("{base}_{suffix}"),
        locale,
        Some(&merged_count_vars(count, vars)),
    )
}

pub fn files_search_text(key: &str, locale: Option<&str>, vars: Option<&Value>) -> String {
    catalog_text(files_catalog(locale), key, vars)
}

pub fn files_search_plural_text(
    base: &str,
    count: i64,
    locale: Option<&str>,
    vars: Option<&Value>,
) -> String {
    let suffix = if count == 1 { "one" } else { "other" };
    files_search_text(
        &format!("{base}_{suffix}"),
        locale,
        Some(&merged_count_vars(count, vars)),
    )
}

const PERSISTED_STATUS_KEYS: [&str; 10] = [
    "status.turnFailed",
    "status.turnStopped",
    "status.stoppedByYou",
    "status.noNextOwner",
    "status.worktreeReady",
    "status.archived",
    "status.limitAgentMessages",
    "status.limitMemberWakes",
    "status.limitInputTokens",
    "status.limitContext",
];

fn escape_regex(text: &str) -> String {
    let mut escaped = String::new();
    for ch in text.chars() {
        if matches!(
            ch,
            '.' | '*' | '+' | '?' | '^' | '$' | '{' | '}' | '(' | ')' | '|' | '[' | ']' | '\\'
        ) {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

fn status_matcher(template: &str) -> (Vec<String>, regex::Regex) {
    let placeholders = regex::Regex::new(r"\{(\w+)\}").expect("placeholder regex");
    let mut names = Vec::new();
    let mut source = String::from("(?s)^");
    let mut last = 0;
    for capture in placeholders.captures_iter(template) {
        let whole = capture.get(0).expect("whole");
        source.push_str(&escape_regex(&template[last..whole.start()]));
        names.push(capture.get(1).expect("name").as_str().to_string());
        source.push_str("(.+?)");
        last = whole.end();
    }
    source.push_str(&escape_regex(&template[last..]));
    source.push('$');
    (
        names,
        regex::Regex::new(&source).expect("status matcher regex"),
    )
}

pub fn is_legacy_waiting_for_you_body(body: &str) -> bool {
    body.trim().starts_with("Waiting for you")
}

pub fn match_group_status_body(body: &str) -> Value {
    let text = body.trim();
    if is_legacy_waiting_for_you_body(text) {
        return Value::Null;
    }
    let english = group_catalog(Some("en"));
    for key in PERSISTED_STATUS_KEYS {
        let Some(template) = english.get(key).and_then(Value::as_str) else {
            continue;
        };
        let (names, pattern) = status_matcher(template);
        let Some(found) = pattern.captures(text) else {
            continue;
        };
        let mut vars = Map::new();
        for (index, name) in names.iter().enumerate() {
            vars.insert(
                name.clone(),
                Value::String(
                    found
                        .get(index + 1)
                        .map(|part| part.as_str())
                        .unwrap_or("")
                        .to_string(),
                ),
            );
        }
        return json!({"key": key, "vars": Value::Object(vars)});
    }
    Value::Null
}

pub fn localize_group_status_body(body: &str, locale: Option<&str>) -> String {
    let trimmed = body.trim();
    if is_legacy_waiting_for_you_body(body) {
        return trimmed.replacen(
            "Waiting for you",
            &group_status_label("waitingForYou", locale),
            1,
        );
    }
    let found = match_group_status_body(body);
    if found.is_null() {
        return body.to_string();
    }
    group_text(
        found["key"].as_str().unwrap_or(""),
        locale,
        found.get("vars"),
    )
}
