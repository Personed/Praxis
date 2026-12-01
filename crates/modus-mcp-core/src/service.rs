use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

pub const MAX_MCP_CONTENT_BLOCKS: usize = 50;
pub const MAX_MCP_CONTENT_BYTES: usize = 64 * 1024;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn encode_mcp_identity_part(value: &str) -> String {
    format!("{}_{}", value.len(), hex(value.as_bytes()))
}

fn base64url(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let raw = chunk.iter().fold(0u32, |n, b| (n << 8) | u32::from(*b));
        let n = raw << ((3 - chunk.len()) * 8);
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 63) as usize] as char);
        }
    }
    out
}

fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

pub fn mcp_tool_name(
    server: &str,
    tool: &str,
    permission_mode: &str,
    config_identity: Option<&str>,
) -> String {
    let prefix = format!("mcp_v1_{permission_mode}_");
    let mut identity = format!(
        "{}_{}",
        encode_mcp_identity_part(server),
        encode_mcp_identity_part(tool)
    );
    if let Some(config_identity) = config_identity {
        identity.push('_');
        identity.push_str(&encode_mcp_identity_part(config_identity));
    }
    let encoded = format!("{prefix}{identity}");
    if utf16_len(&encoded) <= 64 {
        return encoded;
    }
    format!(
        "{prefix}h_{}",
        base64url(&Sha256::digest(identity.as_bytes()))
    )
}

pub fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    if max_bytes == 0 {
        return String::new();
    }
    let mut output = String::new();
    let mut used = 0;
    for character in text.chars() {
        let bytes = character.len_utf8();
        if used + bytes > max_bytes {
            break;
        }
        output.push(character);
        used += bytes;
    }
    output
}

fn append_text(parts: &mut Vec<Value>, body_bytes: &mut usize, value: &str, budget: usize) {
    let text = truncate_utf8(value, budget.saturating_sub(*body_bytes));
    if text.is_empty() {
        return;
    }
    *body_bytes += text.len();
    let mut part = Map::new();
    part.insert("type".into(), "text".into());
    part.insert("text".into(), text.into());
    parts.push(Value::Object(part));
}

pub fn to_agent_content(items: &[Value], appended_text: Option<&str>) -> Vec<Value> {
    let mut parts = Vec::new();
    let safe_extra = appended_text
        .filter(|text| !text.is_empty())
        .map(|text| truncate_utf8(text, MAX_MCP_CONTENT_BYTES))
        .unwrap_or_default();
    let extra_bytes = safe_extra.len();
    let reserved_slots = usize::from(!safe_extra.is_empty());
    let needs_block_marker = items.len() > MAX_MCP_CONTENT_BLOCKS - reserved_slots;
    let source_slots = MAX_MCP_CONTENT_BLOCKS - reserved_slots - usize::from(needs_block_marker);
    let body_byte_budget = MAX_MCP_CONTENT_BYTES - extra_bytes;
    let mut body_bytes = 0;
    for raw_item in items.iter().take(source_slots) {
        let item = raw_item.as_object();
        if item.and_then(|i| i.get("type")).and_then(Value::as_str) == Some("text")
            && item
                .and_then(|i| i.get("text"))
                .and_then(Value::as_str)
                .is_some()
        {
            append_text(
                &mut parts,
                &mut body_bytes,
                item.and_then(|i| i.get("text"))
                    .and_then(Value::as_str)
                    .unwrap(),
                body_byte_budget,
            );
        } else if item.and_then(|i| i.get("type")).and_then(Value::as_str) == Some("image")
            && item
                .and_then(|i| i.get("data"))
                .and_then(Value::as_str)
                .is_some_and(|v| !v.is_empty())
            && item
                .and_then(|i| i.get("mimeType"))
                .and_then(Value::as_str)
                .is_some_and(|v| !v.is_empty())
        {
            let data = item
                .and_then(|i| i.get("data"))
                .and_then(Value::as_str)
                .unwrap();
            let mime = item
                .and_then(|i| i.get("mimeType"))
                .and_then(Value::as_str)
                .unwrap();
            if data.len() + mime.len() <= body_byte_budget.saturating_sub(body_bytes) {
                let mut part = Map::new();
                part.insert("type".into(), "image".into());
                part.insert("data".into(), data.into());
                part.insert("mimeType".into(), mime.into());
                parts.push(Value::Object(part));
                body_bytes += data.len() + mime.len();
            } else {
                append_text(
                    &mut parts,
                    &mut body_bytes,
                    "[MCP image omitted: content limit exceeded.]",
                    body_byte_budget,
                );
            }
        } else {
            append_text(
                &mut parts,
                &mut body_bytes,
                "[Unsupported MCP content omitted.]",
                body_byte_budget,
            );
        }
    }
    if needs_block_marker {
        append_text(
            &mut parts,
            &mut body_bytes,
            "[Additional MCP content omitted.]",
            body_byte_budget,
        );
    }
    if !safe_extra.is_empty() {
        let mut part = Map::new();
        part.insert("type".into(), "text".into());
        part.insert("text".into(), safe_extra.into());
        parts.push(Value::Object(part));
    }
    if parts.is_empty() {
        let mut part = Map::new();
        part.insert("type".into(), "text".into());
        part.insert("text".into(), "(no content)".into());
        parts.push(Value::Object(part));
    }
    parts
}

pub fn to_parameters_schema(input_schema: Option<&Value>) -> Value {
    let mut schema = input_schema
        .and_then(Value::as_object)
        .cloned()
        .or_else(|| {
            input_schema.and_then(Value::as_array).map(|items| {
                items
                    .iter()
                    .enumerate()
                    .map(|(index, value)| (index.to_string(), value.clone()))
                    .collect()
            })
        })
        .unwrap_or_default();
    schema.insert("type".into(), "object".into());
    if !schema.contains_key("properties") {
        schema.insert("properties".into(), Value::Object(Map::new()));
    }
    Value::Object(schema)
}

pub fn mcp_tool_static_projection(input: &Value) -> Value {
    let server_name = input
        .get("serverName")
        .and_then(Value::as_str)
        .unwrap_or("");
    let tool_name = input.get("toolName").and_then(Value::as_str).unwrap_or("");
    let mode = if input.get("readOnlyAllowlisted").and_then(Value::as_bool) == Some(true) {
        "allowlisted"
    } else {
        "dangerous"
    };
    let config_identity = input.get("configIdentity").and_then(Value::as_str);
    let description = input
        .get("description")
        .and_then(Value::as_str)
        .map(crate::js_trim)
        .filter(|v| !v.is_empty())
        .unwrap_or("")
        .to_owned();
    let description = if description.is_empty() {
        format!("Tool \"{tool_name}\" provided by the \"{server_name}\" MCP server.")
    } else {
        description
    };
    let mut out = Map::new();
    out.insert(
        "name".into(),
        mcp_tool_name(server_name, tool_name, mode, config_identity).into(),
    );
    out.insert("label".into(), format!("{server_name}: {tool_name}").into());
    out.insert("description".into(), description.into());
    out.insert(
        "parameters".into(),
        to_parameters_schema(input.get("inputSchema")),
    );
    Value::Object(out)
}
