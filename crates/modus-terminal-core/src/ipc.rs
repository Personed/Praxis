//! Input validation for the `terminal:*` invoke channels, reproducing the Zod
//! schemas in `ipc/schemas-part-01.ts` (non-strict objects: unknown keys are
//! stripped) and the `parseIpcInput` error text.

use crate::text::js_trim;
use serde_json::{Map, Value};

pub const TERMINAL_CREATE: &str = "terminal:create";
pub const TERMINAL_WRITE: &str = "terminal:write";
pub const TERMINAL_RESIZE: &str = "terminal:resize";
pub const TERMINAL_KILL: &str = "terminal:kill";
pub const TERMINAL_REMOVE: &str = "terminal:remove";
pub const TERMINAL_LIST: &str = "terminal:list";
pub const TERMINAL_EVENT: &str = "terminal:event";

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalCreateInput {
    pub workspace_id: String,
    pub cwd: Option<String>,
    pub cols: Option<u32>,
    pub rows: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalWriteInput {
    pub terminal_id: String,
    pub data: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalResizeInput {
    pub terminal_id: String,
    pub cols: u32,
    pub rows: u32,
}

pub(crate) fn js_type_name(value: Option<&Value>) -> &'static str {
    match value {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    }
}

pub(crate) fn payload_error(channel: &str, issues: &[String]) -> String {
    format!("Invalid IPC payload for {channel}: {}", issues.join(", "))
}

/// `z.string().trim().min(1)`.
pub(crate) fn non_empty_string(value: Option<&Value>, issues: &mut Vec<String>) -> Option<String> {
    match value {
        Some(Value::String(text)) => {
            let trimmed = js_trim(text);
            if trimmed.is_empty() {
                issues.push("Too small: expected string to have >=1 characters".into());
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        other => {
            issues.push(format!(
                "Invalid input: expected string, received {}",
                js_type_name(other)
            ));
            None
        }
    }
}

/// `z.string()` (no trimming).
fn plain_string(value: Option<&Value>, issues: &mut Vec<String>) -> Option<String> {
    match value {
        Some(Value::String(text)) => Some(text.clone()),
        other => {
            issues.push(format!(
                "Invalid input: expected string, received {}",
                js_type_name(other)
            ));
            None
        }
    }
}

/// `z.number().int().min(min).max(max)`.
fn bounded_int(value: Option<&Value>, min: u32, max: u32, issues: &mut Vec<String>) -> Option<u32> {
    let Some(number) = value.and_then(Value::as_f64) else {
        issues.push(format!(
            "Invalid input: expected number, received {}",
            js_type_name(value)
        ));
        return None;
    };
    if number.fract() != 0.0 {
        issues.push("Invalid input: expected int, received number".into());
        return None;
    }
    let before = issues.len();
    if number > MAX_SAFE_INTEGER {
        issues.push("Too big: expected int to be <=9007199254740991".into());
    } else if number < -MAX_SAFE_INTEGER {
        issues.push("Too small: expected int to be >=-9007199254740991".into());
    }
    if number < f64::from(min) {
        issues.push(format!("Too small: expected number to be >={min}"));
    } else if number > f64::from(max) {
        issues.push(format!("Too big: expected number to be <={max}"));
    }
    (issues.len() == before).then_some(number as u32)
}

pub(crate) fn object<'a>(
    input: Option<&'a Value>,
    channel: &str,
) -> Result<&'a Map<String, Value>, String> {
    match input {
        Some(Value::Object(object)) => Ok(object),
        other => Err(payload_error(
            channel,
            &[format!(
                "Invalid input: expected object, received {}",
                js_type_name(other)
            )],
        )),
    }
}

pub fn parse_terminal_create(input: Option<&Value>) -> Result<TerminalCreateInput, String> {
    let object = object(input, TERMINAL_CREATE)?;
    let mut issues = Vec::new();
    let workspace_id = non_empty_string(object.get("workspaceId"), &mut issues);
    let cwd = object
        .get("cwd")
        .and_then(|value| non_empty_string(Some(value), &mut issues));
    let cols = object
        .get("cols")
        .and_then(|value| bounded_int(Some(value), 20, 500, &mut issues));
    let rows = object
        .get("rows")
        .and_then(|value| bounded_int(Some(value), 5, 200, &mut issues));
    match workspace_id {
        Some(workspace_id) if issues.is_empty() => Ok(TerminalCreateInput {
            workspace_id,
            cwd,
            cols,
            rows,
        }),
        _ => Err(payload_error(TERMINAL_CREATE, &issues)),
    }
}

pub fn parse_terminal_write(input: Option<&Value>) -> Result<TerminalWriteInput, String> {
    let object = object(input, TERMINAL_WRITE)?;
    let mut issues = Vec::new();
    let terminal_id = non_empty_string(object.get("terminalId"), &mut issues);
    let data = plain_string(object.get("data"), &mut issues);
    match (terminal_id, data) {
        (Some(terminal_id), Some(data)) if issues.is_empty() => {
            Ok(TerminalWriteInput { terminal_id, data })
        }
        _ => Err(payload_error(TERMINAL_WRITE, &issues)),
    }
}

pub fn parse_terminal_resize(input: Option<&Value>) -> Result<TerminalResizeInput, String> {
    let object = object(input, TERMINAL_RESIZE)?;
    let mut issues = Vec::new();
    let terminal_id = non_empty_string(object.get("terminalId"), &mut issues);
    let cols = bounded_int(object.get("cols"), 20, 500, &mut issues);
    let rows = bounded_int(object.get("rows"), 5, 200, &mut issues);
    match (terminal_id, cols, rows) {
        (Some(terminal_id), Some(cols), Some(rows)) if issues.is_empty() => {
            Ok(TerminalResizeInput {
                terminal_id,
                cols,
                rows,
            })
        }
        _ => Err(payload_error(TERMINAL_RESIZE, &issues)),
    }
}

/// `sessionIdSchema` as used by `terminal:kill` / `terminal:remove`.
pub fn parse_terminal_id(input: Option<&Value>, channel: &str) -> Result<String, String> {
    let mut issues = Vec::new();
    non_empty_string(input, &mut issues).ok_or_else(|| payload_error(channel, &issues))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn create_error(value: Option<Value>) -> String {
        parse_terminal_create(value.as_ref()).unwrap_err()
    }

    #[test]
    fn terminal_create_matches_zod() {
        let prefix = "Invalid IPC payload for terminal:create: ";
        let cases: Vec<(Option<Value>, &str)> = vec![
            (None, "Invalid input: expected object, received undefined"),
            (
                Some(Value::Null),
                "Invalid input: expected object, received null",
            ),
            (
                Some(json!("x")),
                "Invalid input: expected object, received string",
            ),
            (
                Some(json!([])),
                "Invalid input: expected object, received array",
            ),
            (
                Some(json!({})),
                "Invalid input: expected string, received undefined",
            ),
            (
                Some(json!({ "workspaceId": "w", "cwd": " " })),
                "Too small: expected string to have >=1 characters",
            ),
            (
                Some(json!({ "workspaceId": "w", "cols": 19 })),
                "Too small: expected number to be >=20",
            ),
            (
                Some(json!({ "workspaceId": "w", "cols": 501, "rows": 4 })),
                "Too big: expected number to be <=500, Too small: expected number to be >=5",
            ),
            (
                Some(json!({ "workspaceId": "w", "cols": 20.5 })),
                "Invalid input: expected int, received number",
            ),
            (
                Some(json!({ "workspaceId": "w", "cols": "80" })),
                "Invalid input: expected number, received string",
            ),
            (
                Some(json!({ "workspaceId": "w", "cols": null })),
                "Invalid input: expected number, received null",
            ),
            (
                Some(json!({ "workspaceId": "w", "cols": true })),
                "Invalid input: expected number, received boolean",
            ),
            (
                Some(json!({ "workspaceId": "w", "cwd": null })),
                "Invalid input: expected string, received null",
            ),
            (
                Some(json!({ "workspaceId": 1, "cols": "x", "rows": 1.5 })),
                "Invalid input: expected string, received number, Invalid input: expected number, received string, Invalid input: expected int, received number",
            ),
            (
                Some(json!({ "workspaceId": "w", "cols": 1e20 })),
                "Too big: expected int to be <=9007199254740991, Too big: expected number to be <=500",
            ),
            (
                Some(json!({ "workspaceId": "w", "cols": -1e20 })),
                "Too small: expected int to be >=-9007199254740991, Too small: expected number to be >=20",
            ),
            (
                Some(json!({ "workspaceId": "w", "rows": 1e300, "cols": 5e15 })),
                "Too big: expected number to be <=500, Too big: expected int to be <=9007199254740991, Too big: expected number to be <=200",
            ),
            (
                Some(json!({ "workspaceId": "w", "cwd": 5 })),
                "Invalid input: expected string, received number",
            ),
            (
                Some(json!({ "workspaceId": "", "cols": 1 })),
                "Too small: expected string to have >=1 characters, Too small: expected number to be >=20",
            ),
        ];
        for (input, expected) in cases {
            assert_eq!(
                create_error(input.clone()),
                format!("{prefix}{expected}"),
                "{input:?}"
            );
        }
    }

    #[test]
    fn terminal_create_trims_and_strips_unknown_keys() {
        assert_eq!(
            parse_terminal_create(Some(
                &json!({ "workspaceId": " w ", "cwd": " /a ", "cols": 80, "rows": 24, "extra": 1 })
            ))
            .unwrap(),
            TerminalCreateInput {
                workspace_id: "w".into(),
                cwd: Some("/a".into()),
                cols: Some(80),
                rows: Some(24),
            }
        );
        assert_eq!(
            parse_terminal_create(Some(&json!({ "workspaceId": "\u{85}" })))
                .unwrap()
                .workspace_id,
            "\u{85}"
        );
    }

    #[test]
    fn terminal_write_and_resize_match_zod() {
        assert_eq!(
            parse_terminal_write(None).unwrap_err(),
            "Invalid IPC payload for terminal:write: Invalid input: expected object, received undefined"
        );
        assert_eq!(
            parse_terminal_write(Some(&json!({}))).unwrap_err(),
            "Invalid IPC payload for terminal:write: Invalid input: expected string, received undefined, Invalid input: expected string, received undefined"
        );
        assert_eq!(
            parse_terminal_write(Some(&json!({ "terminalId": " t ", "data": " d " }))).unwrap(),
            TerminalWriteInput {
                terminal_id: "t".into(),
                data: " d ".into()
            }
        );
        assert_eq!(
            parse_terminal_write(Some(&json!({
                "terminalId": "t",
                "data": "echo RENDER_UNICODE_🚀 é 中\n"
            })))
            .unwrap(),
            TerminalWriteInput {
                terminal_id: "t".into(),
                data: "echo RENDER_UNICODE_🚀 é 中\n".into()
            }
        );
        assert_eq!(
            parse_terminal_write(Some(&json!({ "terminalId": "t", "data": 5 }))).unwrap_err(),
            "Invalid IPC payload for terminal:write: Invalid input: expected string, received number"
        );
        assert_eq!(
            parse_terminal_write(Some(&json!({ "terminalId": "", "data": "x", "z": 1 })))
                .unwrap_err(),
            "Invalid IPC payload for terminal:write: Too small: expected string to have >=1 characters"
        );
        assert_eq!(
            parse_terminal_resize(Some(&json!({}))).unwrap_err(),
            "Invalid IPC payload for terminal:resize: Invalid input: expected string, received undefined, Invalid input: expected number, received undefined, Invalid input: expected number, received undefined"
        );
        assert_eq!(
            parse_terminal_resize(Some(&json!({ "terminalId": "t", "cols": 20, "rows": 5 })))
                .unwrap(),
            TerminalResizeInput {
                terminal_id: "t".into(),
                cols: 20,
                rows: 5
            }
        );
        assert_eq!(
            parse_terminal_resize(Some(
                &json!({ "terminalId": "t", "cols": 10.5, "rows": 300 })
            ))
            .unwrap_err(),
            "Invalid IPC payload for terminal:resize: Invalid input: expected int, received number, Too big: expected number to be <=200"
        );
    }

    #[test]
    fn terminal_id_matches_session_id_schema() {
        let cases: Vec<(Option<Value>, &str)> = vec![
            (None, "Invalid input: expected string, received undefined"),
            (
                Some(Value::Null),
                "Invalid input: expected string, received null",
            ),
            (
                Some(json!("")),
                "Too small: expected string to have >=1 characters",
            ),
            (
                Some(json!("  ")),
                "Too small: expected string to have >=1 characters",
            ),
            (
                Some(json!(5)),
                "Invalid input: expected string, received number",
            ),
            (
                Some(json!({})),
                "Invalid input: expected string, received object",
            ),
        ];
        for (input, expected) in cases {
            assert_eq!(
                parse_terminal_id(input.as_ref(), TERMINAL_KILL).unwrap_err(),
                format!("Invalid IPC payload for terminal:kill: {expected}")
            );
        }
        assert_eq!(
            parse_terminal_id(Some(&json!(" id ")), TERMINAL_REMOVE).unwrap(),
            "id"
        );
    }
}
