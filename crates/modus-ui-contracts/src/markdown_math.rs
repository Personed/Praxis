//! Pure markdown math delimiter normalization contracts.

fn replace_math_delimiters_outside_code(text: &str) -> String {
    let mut out = String::new();
    let mut pos = 0;
    while pos < text.len() {
        let display = text[pos..].find("\\[").map(|i| (i, 2usize, "\\]"));
        let inline = text[pos..].find("\\(").map(|i| (i, 1usize, "\\)"));
        let Some((offset, kind, closer)) = (match (display, inline) {
            (Some(a), Some(b)) => Some(if a.0 <= b.0 { a } else { b }),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        }) else {
            out.push_str(&text[pos..]);
            break;
        };
        let start = pos + offset;
        let body_start = start + 2;
        let Some(end_offset) = text[body_start..].find(closer) else {
            out.push_str(&text[pos..]);
            break;
        };
        let body_end = body_start + end_offset;
        out.push_str(&text[pos..start]);
        let body = &text[body_start..body_end];
        if kind == 2 {
            out.push_str("$$\n");
            out.push_str(body.trim());
            out.push_str("\n$$");
        } else {
            out.push('$');
            out.push_str(body);
            out.push('$');
        }
        pos = body_end + 2;
    }
    out
}

/// Align LaTeX-style math fences with the `$…$` / `$$…$$` contract while
/// leaving triple-backtick/tilde fenced code blocks untouched.
pub fn normalize_math_delimiters(markdown: &str) -> String {
    if !markdown.contains("\\(") && !markdown.contains("\\[") {
        return markdown.to_string();
    }
    let mut out = String::new();
    let mut pos = 0;
    while pos < markdown.len() {
        let backtick = markdown[pos..].find("```").map(|i| (i, "```"));
        let tilde = markdown[pos..].find("~~~").map(|i| (i, "~~~"));
        let found = match (backtick, tilde) {
            (Some(a), Some(b)) => Some(if a.0 <= b.0 { a } else { b }),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        let Some((start_offset, marker)) = found else {
            out.push_str(&replace_math_delimiters_outside_code(&markdown[pos..]));
            break;
        };
        let fence_start = pos + start_offset;
        let body_start = fence_start + 3;
        let Some(end_offset) = markdown[body_start..].find(marker) else {
            out.push_str(&replace_math_delimiters_outside_code(&markdown[pos..]));
            break;
        };
        let fence_end = body_start + end_offset + 3;
        out.push_str(&replace_math_delimiters_outside_code(
            &markdown[pos..fence_start],
        ));
        out.push_str(&markdown[fence_start..fence_end]);
        pos = fence_end;
    }
    out
}
