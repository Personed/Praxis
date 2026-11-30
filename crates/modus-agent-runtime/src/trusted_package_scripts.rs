//! Pure trusted `package.json` script metadata parsing.

use serde_json::{Map, Value};

pub const MAX_QA_PACKAGE_BYTES: usize = 256_000;

fn strings_array(value: &Value) -> Vec<Value> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter(|value| value.is_string())
        .cloned()
        .collect()
}

/// Parses trusted package script metadata with JavaScript property-access and
/// projection semantics. Invalid JSON or `null` yields `None`; non-object JSON
/// primitives/arrays project to an empty object, as in the TypeScript helper.
pub fn parse_trusted_package_scripts(content: &str) -> Option<Value> {
    if content.len() > MAX_QA_PACKAGE_BYTES {
        return None;
    }
    let parsed = serde_json::from_str::<Value>(content).ok()?;
    if parsed.is_null() {
        return None;
    }
    let mut output = Map::new();
    let object = parsed.as_object();
    if let Some(name) = object
        .and_then(|parsed| parsed.get("name"))
        .and_then(Value::as_str)
    {
        output.insert("name".to_owned(), Value::String(name.to_owned()));
    }
    if let Some(scripts) = object.and_then(|parsed| parsed.get("scripts"))
        && scripts.is_object()
    {
        output.insert("scripts".to_owned(), scripts.clone());
    }
    if let Some(workspaces) = object.and_then(|parsed| parsed.get("workspaces")) {
        if workspaces.is_array() {
            output.insert(
                "workspaces".to_owned(),
                Value::Array(strings_array(workspaces)),
            );
        } else if let Some(packages) = workspaces
            .get("packages")
            .filter(|packages| packages.is_array())
        {
            let mut projected = Map::new();
            projected.insert("packages".to_owned(), Value::Array(strings_array(packages)));
            output.insert("workspaces".to_owned(), Value::Object(projected));
        }
    }
    Some(Value::Object(output))
}
