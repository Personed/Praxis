//! Pure terminal command and framed-output parsing contracts.

fn json_arg_string(args: Option<&serde_json::Value>, key: &str) -> String {
    args.and_then(|value| value.get(key))
        .map(|value| match value {
            serde_json::Value::String(text) => text.clone(),
            serde_json::Value::Null => String::new(),
            other => other.to_string(),
        })
        .unwrap_or_default()
}

fn terminal_primary_arg_is_command(name: &str) -> bool {
    matches!(name, "bash" | "terminal_run")
}

fn terminal_output_is_framed(name: &str) -> bool {
    matches!(name, "terminal_run" | "terminal_read")
}

pub fn terminal_command(name: &str, args: Option<&serde_json::Value>) -> Option<String> {
    if terminal_primary_arg_is_command(name) {
        let command = json_arg_string(args, "command").trim().to_string();
        return if command.is_empty() {
            None
        } else {
            Some(command)
        };
    }
    let id = json_arg_string(args, "terminal_id").trim().to_string();
    if id.is_empty() {
        None
    } else {
        Some(format!("terminal {id}"))
    }
}

fn extract_terminal_status(line: &str) -> Option<String> {
    let inner = line
        .strip_prefix('[')
        .unwrap_or(line)
        .strip_suffix(']')
        .unwrap_or(line.strip_prefix('[').unwrap_or(line));
    if let Some(dash) = inner.split(" — ").nth(1) {
        return dash
            .split(';')
            .next()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
    }
    let parts: Vec<&str> = inner.split(" · ").collect();
    if parts.len() >= 2 {
        let value = parts[1].trim();
        if !value.is_empty() {
            return Some(value.to_string());
        }
    }
    None
}

pub fn parse_terminal_output(
    name: &str,
    args: Option<&serde_json::Value>,
    output: &str,
) -> serde_json::Value {
    let fallback_command = terminal_command(name, args);
    let truncated = output.contains("[earlier output truncated]");
    let re = regex::Regex::new(r"\n?\[earlier output truncated\]").unwrap();
    let cleaned = re.replace_all(output, "").to_string();

    if !terminal_output_is_framed(name) {
        let mut result = serde_json::Map::new();
        if let Some(command) = fallback_command {
            result.insert("command".to_string(), serde_json::Value::String(command));
        }
        result.insert(
            "body".to_string(),
            serde_json::Value::String(cleaned.trim_end().to_string()),
        );
        result.insert("truncated".to_string(), serde_json::Value::Bool(truncated));
        return serde_json::Value::Object(result);
    }

    let lines: Vec<&str> = cleaned.split('\n').collect();
    let mut command = fallback_command;
    let mut status = None;
    let mut body_start = 0usize;

    if lines.first().is_some_and(|line| line.starts_with("$ ")) {
        command = Some(lines[0][2..].trim().to_string());
        body_start = 1;
    }

    if let Some(status_line) = lines.get(body_start) {
        if status_line.starts_with('[') && status_line.to_lowercase().contains("terminal") {
            status = extract_terminal_status(status_line);
            body_start += 1;
            if lines.get(body_start) == Some(&"") {
                body_start += 1;
            }
        }
    }

    let body = lines[body_start.min(lines.len())..]
        .join("\n")
        .trim()
        .to_string();
    let mut result = serde_json::Map::new();
    if let Some(command) = command.filter(|value| !value.is_empty()) {
        result.insert("command".to_string(), serde_json::Value::String(command));
    }
    if let Some(status) = status.filter(|value| !value.is_empty()) {
        result.insert("status".to_string(), serde_json::Value::String(status));
    }
    result.insert(
        "body".to_string(),
        serde_json::Value::String(if body == "(no new output)" {
            String::new()
        } else {
            body
        }),
    );
    result.insert("truncated".to_string(), serde_json::Value::Bool(truncated));
    serde_json::Value::Object(result)
}
