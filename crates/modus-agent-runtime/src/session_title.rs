//! Pure session-title derivation rules.

use crate::js::{collapse_whitespace, trim, utf16_prefix};

const MAX_TITLE_LENGTH: usize = 50;

/// Whether the existing title is absent, empty, or one of the generated defaults.
pub fn should_replace_session_title(title: Option<&str>) -> bool {
    let Some(title) = title else {
        return true;
    };
    let trimmed = trim(title);
    trimmed.is_empty() || matches!(trimmed, "Modus local agent" | "New chat")
}

/// Derives a normalized, hard-capped session title from the first user prompt.
pub fn derive_session_title(prompt: &str) -> String {
    let collapsed = collapse_whitespace(prompt);
    let title = trim(&collapsed);
    if title.is_empty() {
        return "New chat".to_owned();
    }
    trim(&utf16_prefix(title, MAX_TITLE_LENGTH)).to_owned()
}
