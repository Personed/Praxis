use crate::locale::js_trim;
use url::Url;

pub const MAX_RECENTS_PER_WORKSPACE: usize = 100;

pub fn browser_recent_key(url: &str) -> Option<String> {
    let parsed = Url::parse(url).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    let mut out = format!("{}://{}", parsed.scheme(), parsed.host_str()?);
    if let Some(port) = parsed.port() {
        out.push_str(&format!(":{port}"));
    }
    out.push_str(parsed.path());
    if let Some(query) = parsed.query().filter(|query| !query.is_empty()) {
        out.push('?');
        out.push_str(query);
    }
    Some(out)
}

pub fn fallback_title(url: &str) -> String {
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .filter(|host| !host.is_empty())
        .unwrap_or_else(|| url.into())
}

pub fn browser_recent_write(
    input: &serde_json::Value,
) -> Option<serde_json::Map<String, serde_json::Value>> {
    let url = input.get("url")?.as_str()?;
    let url_key = browser_recent_key(url)?;
    let fallback = fallback_title(url);
    let title = input
        .get("title")
        .and_then(|v| v.as_str())
        .map(js_trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(&fallback);
    let favicon = input
        .get("favicon")
        .and_then(|v| v.as_str())
        .map(js_trim)
        .filter(|v| !v.is_empty());
    let touch = input.get("touch").and_then(|v| v.as_bool()) != Some(false);
    let mut out = serde_json::Map::new();
    out.insert("urlKey".into(), url_key.into());
    out.insert("title".into(), title.into());
    out.insert(
        "favicon".into(),
        favicon.map_or(serde_json::Value::Null, Into::into),
    );
    out.insert("touch".into(), touch.into());
    Some(out)
}
