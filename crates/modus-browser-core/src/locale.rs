pub fn is_js_whitespace(c: char) -> bool {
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

pub fn js_trim(value: &str) -> &str {
    value.trim_matches(is_js_whitespace)
}

pub fn normalize_locale_tag(raw: &str) -> String {
    let tag = js_trim(raw).replace('_', "-");
    if tag.is_empty() { "en-US".into() } else { tag }
}

pub fn build_accept_language_header(locale: &str) -> String {
    let primary = normalize_locale_tag(locale);
    let mut parts = vec![primary.clone()];
    let language = primary.split('-').next().unwrap_or("");
    if !language.is_empty() && !language.eq_ignore_ascii_case(&primary) {
        parts.push(format!("{language};q=0.9"));
    }
    if !language.eq_ignore_ascii_case("en") {
        parts.push("en;q=0.8".into());
    }
    parts.join(",")
}

pub fn encode_uri_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        let c = *byte as char;
        if c.is_ascii_alphanumeric()
            || matches!(c, '-' | '_' | '.' | '!' | '~' | '*' | '\'' | '(' | ')')
        {
            out.push(c);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub fn google_search_url(query: &str, locale: &str) -> String {
    format!(
        "https://www.google.com/search?hl={}&q={}",
        encode_uri_component(&normalize_locale_tag(locale)),
        encode_uri_component(query)
    )
}
