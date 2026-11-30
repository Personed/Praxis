use regex::Regex;
use std::sync::OnceLock;
use unicode_normalization::UnicodeNormalization;

/// Search normalization: NFKD, combining marks removed, then lowercase.
pub fn normalize_search_text(text: &str) -> String {
    static MARKS: OnceLock<Regex> = OnceLock::new();
    let marks = MARKS.get_or_init(|| Regex::new(r"\p{M}").unwrap());
    let decomposed: String = text.nfkd().collect();
    marks.replace_all(&decomposed, "").to_lowercase()
}
