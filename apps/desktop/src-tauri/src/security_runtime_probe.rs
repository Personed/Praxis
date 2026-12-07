use std::io::Read;

pub const EVENT_ENDPOINT: &str = "/__modus-security-runtime-probe";
const EVENT_BODY_LIMIT: usize = 8192;
const PROBE_SCRIPT: &str = include_str!("security_runtime_probe.js");

fn enabled() -> bool {
  std::env::var("MODUS_SECURITY_RUNTIME_PROBE").ok().as_deref() == Some("1")
}

pub fn initialization_script() -> &'static str {
  if enabled() { PROBE_SCRIPT } else { "" }
}

pub fn csp_variant() -> Option<String> {
  if !enabled() {
    return None;
  }
  match std::env::var("MODUS_SECURITY_PROBE_CSP_VARIANT").ok().as_deref() {
    Some("no-unsafe-eval") => Some("no-unsafe-eval".to_string()),
    Some("no-localhost-wildcard") => Some("no-localhost-wildcard".to_string()),
    _ => None,
  }
}

pub fn rewrite_html_for_variant(html: &str, variant: &str) -> String {
  match variant {
    "no-unsafe-eval" => html.replace(" 'unsafe-eval'", ""),
    "no-localhost-wildcard" => html
      .replace(" http://localhost:*", "")
      .replace(" ws://localhost:*", ""),
    _ => html.to_string(),
  }
}

pub fn is_event_request(request: &tiny_http::Request) -> bool {
  enabled()
    && request.method() == &tiny_http::Method::Post
    && request.url().split('?').next() == Some(EVENT_ENDPOINT)
}

fn valid_details(value: &serde_json::Value) -> bool {
  match value {
    serde_json::Value::Null | serde_json::Value::Bool(_) | serde_json::Value::Number(_) => true,
    serde_json::Value::String(text) => !text.contains("token="),
    serde_json::Value::Array(items) => items.iter().all(valid_details),
    serde_json::Value::Object(entries) => entries.values().all(valid_details),
  }
}

fn valid_event(body: &str) -> bool {
  const TYPES: &[&str] = &[
    "probe-init",
    "renderer-boot",
    "renderer-boot-timeout",
    "csp-violation",
    "csp-effective",
    "doom-csp-effective",
    "sidecar-websocket-open",
    "sidecar-websocket-error",
    "sidecar-websocket-close",
    "doom-frame-started",
    "doom-support",
    "doom-activation-dispatched",
    "doom-activation-error",
    "doom-state",
    "doom-game-ready",
    "doom-ready-indirect",
    "doom-runtime-error",
    "doom-error",
    "doom-timeout",
    "probe-complete",
  ];
  if body.len() > EVENT_BODY_LIMIT || body.contains("token=") {
    return false;
  }
  let Ok(value) = serde_json::from_str::<serde_json::Value>(body) else {
    return false;
  };
  let Some(object) = value.as_object() else {
    return false;
  };
  let type_valid = object
    .get("type")
    .and_then(serde_json::Value::as_str)
    .is_some_and(|kind| TYPES.contains(&kind));
  type_valid
    && object.get("schemaVersion") == Some(&serde_json::json!(1))
    && object.get("sequence").is_some_and(serde_json::Value::is_number)
    && object
      .get("details")
      .is_none_or(valid_details)
}

fn append_event(body: &str) -> Result<(), String> {
  if !valid_event(body) {
    return Err("invalid security runtime probe event".to_string());
  }
  let path = std::env::var("MODUS_SECURITY_RUNTIME_EVENTS_OUT")
    .map_err(|_| "MODUS_SECURITY_RUNTIME_EVENTS_OUT is not configured".to_string())?;
  let path = std::path::PathBuf::from(path);
  if let Some(parent) = path.parent() {
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
  }
  let mut file = std::fs::OpenOptions::new()
    .create(true)
    .append(true)
    .open(&path)
    .map_err(|error| error.to_string())?;
  use std::io::Write;
  writeln!(file, "{body}").map_err(|error| error.to_string())
}

pub fn respond_to_event_request(mut request: tiny_http::Request) {
  let mut body = String::new();
  let result = request
    .as_reader()
    .take((EVENT_BODY_LIMIT + 1) as u64)
    .read_to_string(&mut body)
    .map_err(|error| error.to_string())
    .and_then(|_| append_event(&body));
  let response = match result {
    Ok(()) => tiny_http::Response::from_string("").with_status_code(204),
    Err(error) => tiny_http::Response::from_string(error).with_status_code(400),
  };
  let _ = request.respond(response);
}

#[cfg(test)]
mod tests {
  use super::{rewrite_html_for_variant, valid_event, EVENT_ENDPOINT, PROBE_SCRIPT};

  #[test]
  fn probe_script_is_top_frame_scoped_and_reports_fixed_signals() {
    assert!(PROBE_SCRIPT.contains("window.top !== window"));
    assert!(PROBE_SCRIPT.contains(EVENT_ENDPOINT));
    assert!(PROBE_SCRIPT.contains("securitypolicyviolation"));
    assert!(PROBE_SCRIPT.contains("csp-effective"));
    assert!(PROBE_SCRIPT.contains("sidecar-websocket-open"));
    assert!(PROBE_SCRIPT.contains("new Proxy(NativeWebSocket"));
    assert!(PROBE_SCRIPT.contains("doom-game-ready"));
    assert!(PROBE_SCRIPT.contains("probe-complete"));
  }

  #[test]
  fn variants_remove_only_the_selected_csp_sources() {
    let html = "script-src 'self' 'unsafe-eval'; connect-src 'self' http://localhost:* ws://localhost:* http://127.0.0.1:*";
    assert_eq!(
      rewrite_html_for_variant(html, "no-unsafe-eval"),
      "script-src 'self'; connect-src 'self' http://localhost:* ws://localhost:* http://127.0.0.1:*"
    );
    assert_eq!(
      rewrite_html_for_variant(html, "no-localhost-wildcard"),
      "script-src 'self' 'unsafe-eval'; connect-src 'self' http://127.0.0.1:*"
    );
  }

  #[test]
  fn event_validation_rejects_tokens_queries_and_unknown_types() {
    assert!(valid_event(
      r#"{"schemaVersion":1,"type":"renderer-boot","sequence":1,"details":{"rootChildCount":1}}"#
    ));
    assert!(!valid_event(
      r#"{"schemaVersion":1,"type":"unknown","sequence":1,"details":{}}"#
    ));
    assert!(!valid_event(
      r#"{"schemaVersion":1,"type":"csp-violation","sequence":1,"details":{"blockedUrl":"ws://127.0.0.1/?token=secret"}}"#
    ));
  }
}
