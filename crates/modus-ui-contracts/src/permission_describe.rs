//! Pure permission and tool-call description contracts.

fn permission_trimmed_string(value: &serde_json::Value) -> Option<String> {
    let text = value.as_str()?;
    if text.trim().is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

fn permission_record(value: &serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
    value
        .as_object()
        .cloned()
        .unwrap_or_else(serde_json::Map::new)
}

fn permission_in_tab(view_id: Option<String>) -> String {
    view_id
        .map(|id| format!(" in tab {id}"))
        .unwrap_or_else(|| " in the active tab".to_string())
}

fn permission_json_details(value: &serde_json::Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_else(|_| "null".to_string())
}

fn permission_prefix_lines(text: &str, prefix: &str) -> Vec<String> {
    text.split('\n')
        .map(|line| format!("{prefix}{line}"))
        .collect()
}

pub fn edit_diff(input: &serde_json::Value) -> String {
    let mut pairs = Vec::new();
    let mut push_pair = |value: &serde_json::Value| {
        let item = permission_record(value);
        let old_text = item
            .get("oldText")
            .or_else(|| item.get("old_string"))
            .or_else(|| item.get("oldString"))
            .and_then(|value| value.as_str());
        let new_text = item
            .get("newText")
            .or_else(|| item.get("new_string"))
            .or_else(|| item.get("newString"))
            .and_then(|value| value.as_str());
        if old_text.is_some() || new_text.is_some() {
            pairs.push((
                old_text.unwrap_or("").to_string(),
                new_text.unwrap_or("").to_string(),
            ));
        }
    };
    if let Some(edits) = input.get("edits").and_then(|value| value.as_array()) {
        for edit in edits {
            push_pair(edit);
        }
    } else {
        push_pair(input);
    }
    if pairs.is_empty() {
        return permission_json_details(input);
    }
    pairs
        .iter()
        .map(|(old_text, new_text)| {
            let mut lines = vec!["@@".to_string()];
            lines.extend(permission_prefix_lines(old_text, "-"));
            lines.extend(permission_prefix_lines(new_text, "+"));
            lines.join("\n")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn permission_description(summary: String, details: Option<String>) -> serde_json::Value {
    let mut output = serde_json::Map::new();
    output.insert("summary".to_string(), serde_json::Value::String(summary));
    if let Some(details) = details {
        output.insert("details".to_string(), serde_json::Value::String(details));
    }
    serde_json::Value::Object(output)
}

fn describe_cdp_call(input: &serde_json::Map<String, serde_json::Value>) -> serde_json::Value {
    let method = input
        .get("method")
        .and_then(permission_trimmed_string)
        .unwrap_or_else(|| "unknown method".to_string());
    let params = input
        .get("params")
        .map(permission_record)
        .unwrap_or_else(serde_json::Map::new);
    let tab = permission_in_tab(input.get("viewId").and_then(permission_trimmed_string));
    let params_value = serde_json::Value::Object(params);
    if method == "Runtime.evaluate" {
        if let Some(expression) = params_value
            .get("expression")
            .and_then(|value| value.as_str())
        {
            return permission_description(
                format!("Run JavaScript{tab}"),
                Some(expression.to_string()),
            );
        }
    }
    if method == "Runtime.callFunctionOn" {
        if let Some(declaration) = params_value
            .get("functionDeclaration")
            .and_then(|value| value.as_str())
        {
            return permission_description(
                format!("Run JavaScript{tab}"),
                Some(declaration.to_string()),
            );
        }
    }
    if method == "Page.navigate" {
        if let Some(url) = params_value.get("url").and_then(permission_trimmed_string) {
            return permission_description(format!("Open {url}{tab}"), None);
        }
    }
    if method.starts_with("Input.") {
        return permission_description(
            format!("Send input to the page{tab}"),
            Some(permission_json_details(&params_value)),
        );
    }
    permission_description(
        format!("Send browser command {method}{tab}"),
        Some(permission_json_details(&params_value)),
    )
}

pub fn describe_tool_call(tool_name: &str, raw_input: &serde_json::Value) -> serde_json::Value {
    let input = permission_record(raw_input);
    if tool_name == "browser_cdp" {
        return describe_cdp_call(&input);
    }
    if tool_name == "browser_tabs" {
        let action = input.get("action").and_then(permission_trimmed_string);
        if action.as_deref() == Some("new") {
            let suffix = input
                .get("url")
                .and_then(|value| value.as_str())
                .map(|url| format!(" at {url}"))
                .unwrap_or_default();
            return permission_description(format!("Open a new tab{suffix}"), None);
        }
        if action.as_deref() == Some("close") {
            let view_id = input
                .get("viewId")
                .and_then(permission_trimmed_string)
                .unwrap_or_else(|| "(active)".to_string());
            return permission_description(format!("Close tab {view_id}"), None);
        }
        if action.as_deref() == Some("select") {
            let view_id = input
                .get("viewId")
                .and_then(permission_trimmed_string)
                .unwrap_or_else(|| "(active)".to_string());
            return permission_description(format!("Switch to tab {view_id}"), None);
        }
        return permission_description("List browser tabs".to_string(), None);
    }
    if let Some(command) = input.get("command").and_then(permission_trimmed_string) {
        return permission_description("Run a shell command".to_string(), Some(command));
    }
    if let Some(path) = input.get("path").and_then(permission_trimmed_string) {
        if tool_name == "write" {
            let content = input
                .get("content")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            return permission_description(format!("Write file {path}"), Some(content.to_string()));
        }
        if tool_name == "edit" {
            return permission_description(
                format!("Edit file {path}"),
                Some(edit_diff(&serde_json::Value::Object(input))),
            );
        }
        return permission_description(format!("Use {tool_name} on {path}"), None);
    }
    permission_description(
        format!("Use tool {tool_name}"),
        Some(permission_json_details(&serde_json::Value::Object(input))),
    )
}
