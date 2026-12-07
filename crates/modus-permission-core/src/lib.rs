use serde_json::{Map, Value};

pub fn normalize_permission_target(target: &str) -> &str {
    target
}

fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0b}' | '\u{0c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

fn js_trim(value: &str) -> &str {
    value.trim_matches(is_js_whitespace)
}

fn posix_resolve(base: &str, input: &str) -> String {
    let combined = if input.starts_with('/') {
        input.to_owned()
    } else if base == "/" {
        format!("/{input}")
    } else {
        format!("{base}/{input}")
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in combined.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    format!("/{}", parts.join("/"))
}

/// POSIX-resolution parity used by the shared fixtures. The TypeScript helper
/// injects the process cwd; this pure form receives it explicitly.
pub fn normalize_approval_cwd_from(cwd: &str, base_cwd: &str) -> String {
    posix_resolve(base_cwd, cwd)
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_owned()
}

pub fn project_approval_mode_key_from(cwd: &str, base_cwd: &str) -> String {
    format!(
        "approval_mode:cwd:{}",
        normalize_approval_cwd_from(cwd, base_cwd)
    )
}

pub fn validate_permission_decision_scope(
    decision: &str,
    scope: Option<&Value>,
) -> Result<(), &'static str> {
    let valid = |key: &str| {
        scope
            .and_then(|scope| scope.get(key))
            .and_then(Value::as_str)
            .is_some_and(|value| !js_trim(value).is_empty())
    };
    if decision == "allow-workspace" && (!valid("workspaceId") || !valid("toolName")) {
        return Err("Workspace and tool identity are required for workspace grants.");
    }
    Ok(())
}

pub fn effective_permission_decision<'a>(
    decision: &'a str,
    scope: Option<&Value>,
    action: Option<&str>,
) -> &'a str {
    let has_workspace = scope
        .and_then(|scope| scope.get("workspaceId"))
        .is_some_and(|v| v.as_str().is_some_and(|text| !text.is_empty()));
    let has_tool = scope
        .and_then(|scope| scope.get("toolName"))
        .is_some_and(|v| v.as_str().is_some_and(|text| !text.is_empty()));
    // REA operations are per-call approval only: a workspace grant must never
    // become durable for them, regardless of scope completeness.
    if action == Some("rea.call") && decision == "allow-workspace" {
        return "allow-once";
    }
    if decision == "allow-workspace" && (!has_workspace || !has_tool) {
        "allow-once"
    } else {
        decision
    }
}

pub fn denial_target_suffix(reason: &str) -> String {
    format!(" ({reason})")
}

pub fn permission_decision_envelope(input: &Value) -> Value {
    let mut out = Map::new();
    for key in ["id", "action", "target", "decision", "createdAt"] {
        let mut value = input.get(key).cloned().unwrap_or(Value::Null);
        if key == "target" {
            value = normalize_permission_target(value.as_str().unwrap_or("")).into();
        }
        out.insert(key.into(), value);
    }
    Value::Object(out)
}

pub fn resolve_approval_mode<'a>(global: &'a str, project: Option<&'a str>) -> &'a str {
    project.unwrap_or(global)
}

pub fn approval_mode_state_from(global: &str, project: Option<&str>) -> Value {
    let mut out = Map::new();
    out.insert("global".into(), global.into());
    out.insert("project".into(), project.map_or(Value::Null, Into::into));
    out.insert(
        "effective".into(),
        resolve_approval_mode(global, project).into(),
    );
    Value::Object(out)
}

pub fn workspace_allow_lookup_input(input: &Value) -> Option<Value> {
    let workspace_id = input.get("workspaceId")?.as_str()?;
    let tool_name = input.get("toolName")?.as_str()?;
    if js_trim(workspace_id).is_empty() || js_trim(tool_name).is_empty() {
        return None;
    }
    let mut out = Map::new();
    for key in ["action", "target", "workspaceId", "toolName"] {
        out.insert(key.into(), input.get(key).cloned().unwrap_or(Value::Null));
    }
    Some(Value::Object(out))
}
