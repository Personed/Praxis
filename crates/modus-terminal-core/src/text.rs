//! JavaScript string semantics shared by the terminal helpers.

/// JavaScript `\s` / `String.prototype.trim` whitespace (WhiteSpace + LineTerminator).
pub fn is_js_whitespace(character: char) -> bool {
    matches!(
        character,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// `String.prototype.trim`.
pub fn js_trim(value: &str) -> &str {
    value.trim_matches(is_js_whitespace)
}

/// `value.replace(/\s+/g, " ").trim()`.
pub fn collapse_whitespace(value: &str) -> String {
    js_split_whitespace(value).collect::<Vec<_>>().join(" ")
}

/// Non-empty tokens of `value.trim().split(/\s+/)`.
pub fn js_split_whitespace(value: &str) -> impl Iterator<Item = &str> {
    value
        .split(is_js_whitespace)
        .filter(|token| !token.is_empty())
}

/// JavaScript `string.length` (UTF-16 code units).
pub fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

/// `string.slice(0, end)` in UTF-16 units. A split surrogate pair cannot be
/// represented in Rust and becomes U+FFFD.
pub fn utf16_prefix(value: &str, end: usize) -> String {
    let units: Vec<u16> = value.encode_utf16().take(end).collect();
    String::from_utf16_lossy(&units)
}

/// `string.slice(-length)` in UTF-16 units. A split surrogate pair cannot be
/// represented in Rust and becomes U+FFFD.
pub fn utf16_suffix(value: &str, length: usize) -> String {
    let units: Vec<u16> = value.encode_utf16().collect();
    let start = units.len().saturating_sub(length);
    String::from_utf16_lossy(&units[start..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_whitespace_matches_ecmascript_not_unicode_white_space() {
        assert!(is_js_whitespace('\u{FEFF}'));
        assert!(!is_js_whitespace('\u{85}'));
        assert_eq!(js_trim("\u{FEFF} a \u{3000}"), "a");
        assert_eq!(js_trim("\u{85}a"), "\u{85}a");
    }

    #[test]
    fn collapses_and_splits_like_javascript() {
        assert_eq!(collapse_whitespace("  npm \t run\n dev  "), "npm run dev");
        assert_eq!(collapse_whitespace("   "), "");
        assert_eq!(
            js_split_whitespace(" a  b ").collect::<Vec<_>>(),
            vec!["a", "b"]
        );
    }

    #[test]
    fn utf16_helpers_count_code_units() {
        assert_eq!(utf16_len("a😀"), 3);
        assert_eq!(utf16_prefix("a😀b", 3), "a😀");
        assert_eq!(utf16_prefix("a😀b", 2), "a\u{FFFD}");
        assert_eq!(utf16_suffix("a😀b", 3), "😀b");
        assert_eq!(utf16_suffix("a😀b", 2), "\u{FFFD}b");
    }
}
