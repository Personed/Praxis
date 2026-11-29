use serde_json::{Value, json};

use crate::format_file_line_range;

fn basename(path: &str) -> String {
    path.split(|part| part == '/' || part == char::from_u32(92).unwrap())
        .filter(|part| !part.is_empty())
        .last()
        .unwrap_or(path)
        .to_string()
}

fn text(value: Option<&Value>) -> Option<&str> {
    value
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
}

fn terminal_prefix(value: &str) -> String {
    value.chars().take(6).collect()
}

fn meta(icon: &str, label: String, detail: Option<String>) -> Value {
    let mut output = serde_json::Map::new();
    output.insert("icon".to_string(), json!(icon));
    output.insert("label".to_string(), json!(label));
    if let Some(detail) = detail.filter(|value| !value.is_empty()) {
        output.insert("detail".to_string(), json!(detail));
    }
    Value::Object(output)
}

/// Icon kind and display copy for a composer context token.
pub fn composer_token_meta(item: &Value) -> Value {
    let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "file" => {
            let path = item.get("path").and_then(Value::as_str).unwrap_or("");
            meta(
                "material-file",
                basename(path),
                format_file_line_range(item.get("range").filter(|value| !value.is_null())),
            )
        }
        "folder" => meta(
            "folder",
            format!(
                "{}/",
                basename(item.get("path").and_then(Value::as_str).unwrap_or(""))
            ),
            None,
        ),
        "doc" => meta(
            "doc",
            item.get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            None,
        ),
        "terminal" => meta(
            "terminal",
            format!(
                "terminal:{}",
                terminal_prefix(item.get("terminalId").and_then(Value::as_str).unwrap_or(""))
            ),
            None,
        ),
        "browser" => meta("browser", "Browser".to_string(), None),
        "git-diff" => meta(
            "git-branch",
            if item.get("mode").and_then(Value::as_str) == Some("branch") {
                "Branch"
            } else {
                "Working diff"
            }
            .to_string(),
            None,
        ),
        "past-chat" => meta(
            "message",
            item.get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            None,
        ),
        "project-summary" => meta("report-search", "Project summary".to_string(), None),
        "recent-changes" => meta("list-search", "Recent changes".to_string(), None),
        "rules" => meta("notebook", "Project rules".to_string(), None),
        "search" => meta(
            "search",
            format!(
                "search:{}",
                item.get("query").and_then(Value::as_str).unwrap_or("")
            ),
            None,
        ),
        "design-element" => {
            let element = item.get("element").unwrap_or(&Value::Null);
            let label = text(element.get("componentName"))
                .or_else(|| text(element.get("tagName")))
                .or_else(|| text(element.get("label")))
                .unwrap_or("")
                .to_string();
            meta("inspect", label, None)
        }
        "design-annotation" => meta(
            "pencil",
            item.get("annotation")
                .and_then(|annotation| annotation.get("label"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            None,
        ),
        "excerpt" => {
            let path = item.get("path").and_then(Value::as_str).unwrap_or("");
            meta(
                "material-file",
                basename(path),
                text(item.get("locator")).map(str::to_string),
            )
        }
        _ => meta("file", "context".to_string(), None),
    }
}

/// Composer token content model: metadata plus the optional accent color override.
pub fn composer_token_content(item: &Value) -> Value {
    let mut output = composer_token_meta(item);
    let color = match item.get("type").and_then(Value::as_str) {
        Some("design-element") => item
            .get("element")
            .and_then(|element| element.get("color"))
            .and_then(Value::as_str),
        Some("design-annotation") => item
            .get("annotation")
            .and_then(|annotation| annotation.get("color"))
            .and_then(Value::as_str),
        _ => None,
    };
    if let Some(color) = color.filter(|value| !value.is_empty()) {
        output["color"] = json!(color);
    }
    output
}

/// Static skill-token content model.
pub fn skill_token_content(name: &str) -> Value {
    json!({ "icon": "cube", "label": name })
}
