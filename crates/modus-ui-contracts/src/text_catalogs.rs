use std::sync::OnceLock;

use serde_json::Value;

use crate::{fill_catalog_text, lookup_catalog_text, resolve_group_room_locale};

static SHELL_TEXT_EN: OnceLock<Value> = OnceLock::new();
static SHELL_TEXT_PT: OnceLock<Value> = OnceLock::new();
static SHELL_TEXT_ZH: OnceLock<Value> = OnceLock::new();
static SETTINGS_TEXT_EN: OnceLock<Value> = OnceLock::new();
static SETTINGS_TEXT_PT: OnceLock<Value> = OnceLock::new();

fn embedded_catalog(slot: &'static OnceLock<Value>, json: &str) -> &'static Value {
    slot.get_or_init(|| {
        serde_json::from_str(json).expect("embedded text catalog must be valid JSON")
    })
}

fn shell_text_en() -> &'static Value {
    embedded_catalog(&SHELL_TEXT_EN, include_str!("catalogs/shell_text_en.json"))
}

fn shell_text_pt() -> &'static Value {
    embedded_catalog(&SHELL_TEXT_PT, include_str!("catalogs/shell_text_pt.json"))
}

fn shell_text_zh() -> &'static Value {
    embedded_catalog(&SHELL_TEXT_ZH, include_str!("catalogs/shell_text_zh.json"))
}

fn settings_text_en() -> &'static Value {
    embedded_catalog(
        &SETTINGS_TEXT_EN,
        include_str!("catalogs/settings_text_en.json"),
    )
}

fn settings_text_pt() -> &'static Value {
    embedded_catalog(
        &SETTINGS_TEXT_PT,
        include_str!("catalogs/settings_text_pt.json"),
    )
}

pub fn shell_text(key: &str, locale: Option<&str>, vars: Option<&Value>) -> String {
    let localized = match resolve_group_room_locale(locale) {
        "pt" => shell_text_pt(),
        "zh" => shell_text_zh(),
        _ => shell_text_en(),
    };
    fill_catalog_text(
        &lookup_catalog_text(shell_text_en(), Some(localized), key),
        vars,
    )
}

pub fn settings_text(key: &str, locale: Option<&str>, vars: Option<&Value>) -> String {
    let localized = if resolve_group_room_locale(locale) == "pt" {
        settings_text_pt()
    } else {
        settings_text_en()
    };
    fill_catalog_text(
        &lookup_catalog_text(settings_text_en(), Some(localized), key),
        vars,
    )
}

pub fn settings_plural_text(
    base: &str,
    count: i64,
    locale: Option<&str>,
    vars: Option<&Value>,
) -> String {
    let suffix = if count == 1 { "one" } else { "other" };
    let key = format!("{base}_{suffix}");
    let mut merged = serde_json::Map::new();
    merged.insert("count".to_string(), Value::from(count));
    if let Some(values) = vars.and_then(Value::as_object) {
        for (name, value) in values {
            merged.insert(name.clone(), value.clone());
        }
    }
    settings_text(&key, locale, Some(&Value::Object(merged)))
}
