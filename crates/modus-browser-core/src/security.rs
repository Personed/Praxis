use crate::locale::{google_search_url, js_trim};
use regex::Regex;

pub const DEFAULT_URL: &str = "about:blank";

pub fn workspace_partition(workspace_id: &str) -> String {
    let safe: String = workspace_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-') {
                c
            } else {
                '-'
            }
        })
        .collect();
    format!("persist:modus-browser-{safe}")
}

pub fn is_navigable_url(url: &str) -> bool {
    let lower = js_trim(url).to_ascii_lowercase();
    lower.starts_with("about:") || lower.starts_with("http:") || lower.starts_with("https:")
}

pub fn normalize_browser_url_for_locale(raw_input: &str, locale: &str) -> String {
    let input = js_trim(raw_input);
    if input.is_empty() {
        return DEFAULT_URL.into();
    }
    if is_navigable_url(input) {
        return input.into();
    }
    if Regex::new(r"(?i)^(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?(/.*)?$")
        .unwrap()
        .is_match(input)
    {
        return format!("http://{input}");
    }
    if Regex::new(r"(?i)^[A-Za-z0-9_.-]+\.[a-z]{2,}(:[0-9]+)?(/.*)?$")
        .unwrap()
        .is_match(input)
    {
        return format!("https://{input}");
    }
    google_search_url(input, locale)
}
