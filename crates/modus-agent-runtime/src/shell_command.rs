//! Pure shell-command risk classification shared by the built-in `bash` tool
//! and the custom `terminal_run` tool (`agent/tools/registry.ts`).

use std::sync::OnceLock;

use regex::Regex;

use crate::js::{is_js_whitespace, trim};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ShellCommandClassification {
    pub action: &'static str,
    pub dangerous: bool,
}

fn regex(pattern: &str) -> &'static Regex {
    static GIT: OnceLock<Regex> = OnceLock::new();
    static MUTATING: OnceLock<Regex> = OnceLock::new();
    static EXPANDED_CHECK: OnceLock<Regex> = OnceLock::new();
    static CHECK: OnceLock<Regex> = OnceLock::new();
    let cell = match pattern {
        "git" => &GIT,
        "mutating" => &MUTATING,
        "expanded" => &EXPANDED_CHECK,
        "check" => &CHECK,
        _ => unreachable!(),
    };
    cell.get_or_init(|| {
        let source = match pattern {
            "git" => r"(?i)(?-u:\b)git\s+(?:commit|push|reset|clean|checkout\s+--|restore(?-u:\b)|branch\s+-D|worktree\s+remove|stash\s+(?:drop|clear))(?-u:\b)",
            "mutating" => r"(?i)(?-u:\b)(?:rm|mv|touch|chmod|chown)(?-u:\b)|(?:^|\s)(?:>|>>|<<)\s*|(?-u:\b)(?:npm|pnpm|yarn)\s+(?:i|install|add)(?-u:\b)",
            "expanded" => r"(?i)^(?:npx\s+)?(?:vitest|jest|mocha|tsc|eslint|biome|vite)(?-u:\b)",
            "check" => r"(?i)^(?:npx\s+)?(?:(?:vitest\s+run|biome\s+check|vite\s+build)(?:\s|$)|(?:jest|mocha|tsc|eslint)(?:\s|$))",
            _ => unreachable!(),
        };
        Regex::new(source).unwrap()
    })
}

fn is_git_write_command(command: &str) -> bool {
    regex("git").is_match(command)
}

fn is_mutating_shell_command(command: &str) -> bool {
    regex("mutating").is_match(command)
}

/// JavaScript `command.trim().split(/\s+/)`: after trimming, an empty string
/// still yields one empty token.
fn split_js_whitespace_trimmed(command: &str) -> Vec<&str> {
    let trimmed = trim(command);
    if trimmed.is_empty() {
        return vec![""];
    }
    let mut tokens = Vec::new();
    let mut start: Option<usize> = None;
    for (index, c) in trimmed.char_indices() {
        if is_js_whitespace(c) {
            if let Some(from) = start.take() {
                tokens.push(&trimmed[from..index]);
            }
        } else if start.is_none() {
            start = Some(index);
        }
    }
    if let Some(from) = start {
        tokens.push(&trimmed[from..]);
    }
    tokens
}

fn is_unresolved_package_manager_check_command(command: &str) -> bool {
    let tokens = split_js_whitespace_trimmed(command);
    let package_manager = tokens[0].to_lowercase();
    if package_manager != "npm" && package_manager != "pnpm" && package_manager != "yarn" {
        return false;
    }
    let is_pnpm = package_manager == "pnpm";
    let mut cursor = 1usize;
    if package_manager == "yarn"
        && tokens
            .get(cursor)
            .is_some_and(|token| token.eq_ignore_ascii_case("workspace"))
    {
        if tokens.get(cursor + 1).is_none() {
            return false;
        }
        cursor += 2;
    } else if package_manager != "yarn" {
        while cursor < tokens.len() {
            let option = tokens[cursor].to_lowercase();
            let workspace_option = option == "--workspace"
                || option == "-w"
                || (is_pnpm && (option == "--filter" || option == "-f"));
            if workspace_option {
                if tokens.get(cursor + 1).is_none() {
                    return false;
                }
                cursor += 2;
                continue;
            }
            if option.starts_with("--workspace=")
                || option.starts_with("-w=")
                || (is_pnpm && option.starts_with("--filter="))
                || (is_pnpm && option.starts_with("-f="))
            {
                cursor += 1;
                continue;
            }
            break;
        }
    }
    if tokens
        .get(cursor)
        .is_some_and(|token| token.eq_ignore_ascii_case("run"))
    {
        cursor += 1;
    }
    let Some(script) = tokens.get(cursor) else {
        return false;
    };
    let script = script.trim_end_matches([';', '&', '|']).to_lowercase();
    matches!(script.as_str(), "test" | "typecheck" | "lint" | "build")
}

fn has_shell_expansion_character(command: &str) -> bool {
    command.chars().any(|c| {
        matches!(
            c,
            '$' | '`'
                | '*'
                | '?'
                | '['
                | ']'
                | '{'
                | '}'
                | '('
                | ')'
                | '~'
                | ';'
                | '&'
                | '|'
                | '<'
                | '>'
        )
    })
}

fn trim_js_start(text: &str) -> &str {
    text.trim_start_matches(is_js_whitespace)
}

fn is_expanded_check_command(command: &str) -> bool {
    has_shell_expansion_character(command) && regex("expanded").is_match(trim_js_start(command))
}

fn is_help_or_listing_token(token: &str) -> bool {
    let token = token.to_ascii_lowercase();
    if token == "-h" || token == "-v" {
        return true;
    }
    for option in [
        "--help",
        "--version",
        "--listtests",
        "--list-tests",
        "--list",
        "--showconfig",
    ] {
        if token == option
            || token
                .strip_prefix(option)
                .is_some_and(|rest| rest.starts_with('='))
        {
            return true;
        }
    }
    false
}

fn is_check_execution_command(command: &str) -> bool {
    if split_js_whitespace_trimmed(command)
        .into_iter()
        .any(is_help_or_listing_token)
    {
        return false;
    }
    regex("check").is_match(trim_js_start(command))
}

/// Risk verdict for a raw shell command string. The order is significant: git
/// writes have their own permission action even when they contain shell syntax,
/// recognized check commands always prompt, and all other commands prompt only
/// when they look mutating.
pub fn classify_shell_command(command: &str) -> ShellCommandClassification {
    if is_git_write_command(command) {
        return ShellCommandClassification {
            action: "git.write",
            dangerous: true,
        };
    }
    if is_check_execution_command(command)
        || is_unresolved_package_manager_check_command(command)
        || is_expanded_check_command(command)
    {
        return ShellCommandClassification {
            action: "shell.execute",
            dangerous: true,
        };
    }
    ShellCommandClassification {
        action: "shell.execute",
        dangerous: is_mutating_shell_command(command),
    }
}
