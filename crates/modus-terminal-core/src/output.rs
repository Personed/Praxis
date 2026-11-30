//! Port of `terminal/terminal-output.ts`: byte-accurate slicing for agent
//! reads plus shell argument helpers. Byte offsets are UTF-8 (`Buffer`
//! semantics); lengths of display strings are UTF-16 (JavaScript semantics).

use crate::text::{collapse_whitespace, utf16_len, utf16_prefix};

/// Bounded text with a flag telling whether anything was dropped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bounded {
    pub text: String,
    pub truncated: bool,
}

/// Removes CSI/SGR sequences and the common single-character escapes, exactly
/// like ``/\x1b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g``.
pub fn strip_ansi(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    let mut output = String::with_capacity(value.len());
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '\u{1b}'
            && let Some(length) = escape_length(&chars[index + 1..])
        {
            index += 1 + length;
            continue;
        }
        output.push(chars[index]);
        index += 1;
    }
    output
}

fn escape_length(rest: &[char]) -> Option<usize> {
    let first = *rest.first()?;
    if ('@'..='Z').contains(&first) || ('\\'..='_').contains(&first) {
        return Some(1);
    }
    if first != '[' {
        return None;
    }
    let mut index = 1;
    while rest.get(index).is_some_and(|c| ('0'..='?').contains(c)) {
        index += 1;
    }
    while rest.get(index).is_some_and(|c| (' '..='/').contains(c)) {
        index += 1;
    }
    rest.get(index)
        .is_some_and(|c| ('@'..='~').contains(c))
        .then_some(index + 1)
}

/// Last `max_bytes` UTF-8 bytes of `text`, dropping a partial first line.
/// Mirrors `Buffer.subarray(-maxBytes)`, including `-0` selecting everything.
pub fn tail_text(text: &str, max_bytes: usize) -> Bounded {
    let bytes = text.as_bytes();
    if bytes.len() <= max_bytes {
        return Bounded {
            text: text.to_string(),
            truncated: false,
        };
    }
    let start = if max_bytes == 0 {
        0
    } else {
        bytes.len() - max_bytes
    };
    let sliced = String::from_utf8_lossy(&bytes[start..]);
    let text = match sliced.find('\n') {
        Some(newline) => sliced[newline + 1..].to_string(),
        None => sliced.into_owned(),
    };
    Bounded {
        text,
        truncated: true,
    }
}

/// `formatDuration`: `Nms` below a second, `N.Ns` below a minute, else `MmSs`.
pub fn format_duration(ms: f64) -> String {
    if !ms.is_finite() || ms < 0.0 {
        return "?".to_string();
    }
    if ms < 1000.0 {
        return format!("{}ms", js_math_round(ms));
    }
    if ms < 60_000.0 {
        return format!("{}s", js_to_fixed_1(ms / 1000.0));
    }
    let minutes = (ms / 60_000.0).floor();
    let seconds = js_math_round((ms % 60_000.0) / 1000.0);
    format!("{minutes}m{seconds}s")
}

/// `Math.round` for non-negative finite values (ties toward +infinity).
fn js_math_round(value: f64) -> f64 {
    value.round()
}

/// `Number.prototype.toFixed(1)` for non-negative values below 1e21: rounds
/// the exact binary value, picking the larger candidate on ties.
fn js_to_fixed_1(value: f64) -> String {
    let exact = format!("{value:.60}");
    let (integer, fraction) = exact.split_once('.').expect("fixed format has a point");
    let tenths = fraction.as_bytes()[0] - b'0';
    let round_up = fraction.as_bytes()[1] >= b'5';
    let mut whole: u64 = integer.parse().expect("integer part");
    let mut tenths = u64::from(tenths);
    if round_up {
        tenths += 1;
        if tenths == 10 {
            tenths = 0;
            whole += 1;
        }
    }
    format!("{whole}.{tenths}")
}

/// Compact, single-line label for a command terminal tab.
pub fn derive_title(command: &str) -> String {
    let one_line = collapse_whitespace(command);
    if utf16_len(&one_line) > 60 {
        format!("{}…", utf16_prefix(&one_line, 57))
    } else {
        one_line
    }
}

pub const POWERSHELL_UTF8_PRELUDE: &str = "$OutputEncoding=[Console]::OutputEncoding=[Console]::InputEncoding=[System.Text.Encoding]::UTF8";
pub const CMD_UTF8_PRELUDE: &str = "chcp 65001>nul";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellKind {
    PowerShell,
    Cmd,
    Posix,
}

pub fn shell_kind(shell: &str) -> ShellKind {
    let base = shell.to_lowercase();
    if base.contains("pwsh") || base.contains("powershell") {
        ShellKind::PowerShell
    } else if base.contains("cmd") {
        ShellKind::Cmd
    } else {
        ShellKind::Posix
    }
}

/// Interactive shell args with a UTF-8 console code page; `None` on POSIX.
pub fn interactive_shell_args(shell: &str) -> Option<Vec<String>> {
    let args: &[&str] = match shell_kind(shell) {
        ShellKind::PowerShell => &["-NoLogo", "-NoExit", "-Command", POWERSHELL_UTF8_PRELUDE],
        ShellKind::Cmd => &["/d", "/k", CMD_UTF8_PRELUDE],
        ShellKind::Posix => return None,
    };
    Some(args.iter().map(|arg| (*arg).to_string()).collect())
}

/// Args that make `shell` run one command and exit with its status.
pub fn shell_command_args(shell: &str, command: &str, utf8: bool) -> Vec<String> {
    match shell_kind(shell) {
        ShellKind::PowerShell => {
            let line = if utf8 {
                format!("{POWERSHELL_UTF8_PRELUDE}; {command}")
            } else {
                command.to_string()
            };
            vec![
                "-NoLogo".into(),
                "-NoProfile".into(),
                "-Command".into(),
                line,
            ]
        }
        ShellKind::Cmd => {
            let line = if utf8 {
                format!("{CMD_UTF8_PRELUDE} & {command}")
            } else {
                command.to_string()
            };
            vec!["/d".into(), "/s".into(), "/c".into(), line]
        }
        ShellKind::Posix => vec!["-lc".into(), command.to_string()],
    }
}

/// Incremental read over the capped raw output buffer (`sliceSince`).
pub fn slice_since(
    output: &str,
    produced: u64,
    since_cursor: Option<i64>,
    max_bytes: usize,
) -> Bounded {
    let buffered = output.len() as i64;
    let buffer_start = produced as i64 - buffered;
    let since = since_cursor.unwrap_or(buffer_start);
    if since <= buffer_start {
        let tail = tail_text(output, max_bytes);
        return Bounded {
            truncated: tail.truncated || since < buffer_start,
            text: tail.text,
        };
    }
    let offset = ((since - buffer_start).max(0) as usize).min(output.len());
    tail_text(
        &String::from_utf8_lossy(&output.as_bytes()[offset..]),
        max_bytes,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounded(text: &str, truncated: bool) -> Bounded {
        Bounded {
            text: text.into(),
            truncated,
        }
    }

    #[test]
    fn strip_ansi_matches_typescript_regex() {
        assert_eq!(strip_ansi("\u{1b}[31mred\u{1b}[0m"), "red");
        assert_eq!(strip_ansi("plain text"), "plain text");
        assert_eq!(
            strip_ansi("\u{1b}[1;31mx\u{1b}[0m\u{1b}[31\u{1b}Mq\u{1b}\\z\u{1b}["),
            "x\u{1b}[31qz\u{1b}["
        );
    }

    #[test]
    fn tail_text_matches_buffer_semantics() {
        assert_eq!(tail_text("short", 100), bounded("short", false));
        assert_eq!(tail_text("0123456789abcdefghij", 5), bounded("fghij", true));
        assert_eq!(tail_text("aaa\nbbbbbb", 7), bounded("bbbbbb", true));
        assert_eq!(tail_text("héllo", 4), bounded("\u{FFFD}llo", true));
        assert_eq!(
            tail_text("😀x", 4),
            bounded("\u{FFFD}\u{FFFD}\u{FFFD}x", true)
        );
        assert_eq!(tail_text("😀x", 3), bounded("\u{FFFD}\u{FFFD}x", true));
        assert_eq!(tail_text("abc", 0), bounded("abc", true));
        assert_eq!(tail_text("a\nb", 0), bounded("b", true));
    }

    #[test]
    fn format_duration_matches_javascript_rounding() {
        let cases = [
            (0.0, "0ms"),
            (1.0, "1ms"),
            (999.0, "999ms"),
            (999.5, "1000ms"),
            (0.5, "1ms"),
            (1000.0, "1.0s"),
            (1250.0, "1.3s"),
            (1350.0, "1.4s"),
            (1050.0, "1.1s"),
            (1500.0, "1.5s"),
            (59_900.0, "59.9s"),
            (59_950.0, "60.0s"),
            (59_999.0, "60.0s"),
            (60_000.0, "1m0s"),
            (90_000.0, "1m30s"),
            (119_500.0, "1m60s"),
            (3_599_999.0, "59m60s"),
            (-1.0, "?"),
            (f64::NAN, "?"),
        ];
        for (ms, expected) in cases {
            assert_eq!(format_duration(ms), expected, "{ms}");
        }
    }

    #[test]
    fn derive_title_uses_utf16_lengths() {
        assert_eq!(derive_title("  npm   run   dev  "), "npm run dev");
        assert_eq!(
            derive_title(&"x".repeat(80)),
            format!("{}…", "x".repeat(57))
        );
        assert_eq!(
            derive_title(&format!("a{}", "😀".repeat(40))),
            format!("a{}…", "😀".repeat(28))
        );
    }

    #[test]
    fn shell_args_match_typescript() {
        assert_eq!(
            shell_command_args(
                "C:/Program Files/PowerShell/7/pwsh.exe",
                "npm run dev",
                false
            ),
            ["-NoLogo", "-NoProfile", "-Command", "npm run dev"]
        );
        assert_eq!(
            shell_command_args("powershell.exe", "ls", true),
            [
                "-NoLogo",
                "-NoProfile",
                "-Command",
                &format!("{POWERSHELL_UTF8_PRELUDE}; ls")
            ]
        );
        assert_eq!(
            shell_command_args("C:/WINDOWS/system32/cmd.exe", "dir", true),
            ["/d", "/s", "/c", "chcp 65001>nul & dir"]
        );
        assert_eq!(
            shell_command_args("/bin/bash", "echo hi", true),
            ["-lc", "echo hi"]
        );
        assert_eq!(interactive_shell_args("/bin/zsh"), None);
        assert_eq!(
            interactive_shell_args("CMD.EXE").unwrap(),
            ["/d", "/k", "chcp 65001>nul"]
        );
        assert_eq!(
            interactive_shell_args("pwsh").unwrap(),
            ["-NoLogo", "-NoExit", "-Command", POWERSHELL_UTF8_PRELUDE]
        );
    }

    #[test]
    fn slice_since_matches_typescript() {
        assert_eq!(
            slice_since("hello", 10, Some(7), 100),
            bounded("llo", false)
        );
        assert_eq!(slice_since("hello", 10, Some(20), 100), bounded("", false));
        assert_eq!(
            slice_since("hello", 10, Some(2), 100),
            bounded("hello", true)
        );
        assert_eq!(slice_since("hello", 10, None, 100), bounded("hello", false));
        assert_eq!(
            slice_since("héllo", 6, Some(2), 100),
            bounded("\u{FFFD}llo", false)
        );
    }
}
