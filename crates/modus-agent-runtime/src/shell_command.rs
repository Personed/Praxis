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
    static GIT_NEW_WRITES: OnceLock<Regex> = OnceLock::new();
    static DELETE_VERB: OnceLock<Regex> = OnceLock::new();
    static FIND_DELETE: OnceLock<Regex> = OnceLock::new();
    static DD_OF: OnceLock<Regex> = OnceLock::new();
    static DEVICE_WRITE: OnceLock<Regex> = OnceLock::new();
    static MUTATING: OnceLock<Regex> = OnceLock::new();
    static EXPANDED_CHECK: OnceLock<Regex> = OnceLock::new();
    static CHECK: OnceLock<Regex> = OnceLock::new();
    let cell = match pattern {
        "git" => &GIT,
        "git_new_writes" => &GIT_NEW_WRITES,
        "delete_verb" => &DELETE_VERB,
        "find_delete" => &FIND_DELETE,
        "dd_of" => &DD_OF,
        "device_write" => &DEVICE_WRITE,
        "mutating" => &MUTATING,
        "expanded" => &EXPANDED_CHECK,
        "check" => &CHECK,
        _ => unreachable!(),
    };
    cell.get_or_init(|| {
        let source = match pattern {
            "git" => r"(?i)(?-u:\b)git\s+(?:(?:-C|-c|--git-dir|--work-tree)(?:\s+|=)\S+\s+)*(?:commit|push|reset|clean|checkout\s+--|restore(?-u:\b)|branch\s+-D|worktree\s+remove|stash\s+(?:drop|clear))(?-u:\b)",
            "git_new_writes" => r"(?i)(?-u:\b)git\s+(?:(?:-C|-c|--git-dir|--work-tree)(?:\s+|=)\S+\s+)*(?:rebase|apply|merge|cherry-pick|revert)",
            "delete_verb" => r"(?i)(?-u:\b)(?:rm|rmdir|unlink|shred)(?-u:\b)",
            "find_delete" => r"(?i)(?:^|\s)-delete(?-u:\b)",
            "dd_of" => r"(?i)(?-u:\b)dd\s[^;|&]*(?-u:\b)of=\S",
            "device_write" => r"(?i)(?:^|\s)>+\s*/dev/(?:sd|hd|vd|xvd|nvme|mmcblk|mapper/|disk|rdisk|loop)",
            "mutating" => r"(?i)(?-u:\b)(?:rm|mv|touch|chmod|chown)(?-u:\b)|(?:^|\s)(?:>|>>|<<)\s*|(?-u:\b)(?:npm|pnpm|yarn)\s+(?:i|install|add)(?-u:\b)",
            "expanded" => r"(?i)^(?:npx\s+)?(?:vitest|jest|mocha|tsc|eslint|biome|vite)(?-u:\b)",
            "check" => r"(?i)^(?:npx\s+)?(?:(?:vitest\s+run|biome\s+check|vite\s+build)(?:\s|$)|(?:jest|mocha|tsc|eslint)(?:\s|$))",
            _ => unreachable!(),
        };
        Regex::new(source).unwrap()
    })
}

fn is_git_write_command(command: &str) -> bool {
    if regex("git").is_match(command) {
        return true;
    }
    // Newly added write subcommands replicate the JavaScript `(?![\w-])`
    // negative lookahead manually (the regex crate has no lookahead): a match
    // only counts when the byte after it is not an ASCII word char or `-`, so
    // dashed read-only subcommands like `merge-base` never classify as writes.
    for found in regex("git_new_writes").find_iter(command) {
        let after = command.as_bytes().get(found.end()).copied();
        let blocked =
            after.is_some_and(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
        if !blocked {
            return true;
        }
    }
    false
}

/// Raw-string destructive-delete scan mirroring `isFileDeleteCommand` in
/// `agent/tools/registry.ts`: scanning the raw string covers deletes hidden
/// inside compounds, wrappers, quoting and absolute paths, because a miss
/// stays silent in `auto` while a false positive only prompts.
fn is_file_delete_command(command: &str) -> bool {
    regex("delete_verb").is_match(command)
        || regex("find_delete").is_match(command)
        || regex("dd_of").is_match(command)
}

/// Positive allowlist of destructive device families mirroring
/// `isDeviceWriteCommand` in `agent/tools/registry.ts`.
fn is_device_write_command(command: &str) -> bool {
    regex("device_write").is_match(command)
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

#[derive(Debug)]
struct ShellLexemes {
    tokens: Vec<String>,
    control_syntax: bool,
    malformed: bool,
}

/// Conservative lexer for permission classification only. It is not a shell
/// interpreter: quote/escape normalization exposes concatenated executables,
/// while real control, redirection, expansion, or malformed syntax fails closed.
fn lex_shell_command(command: &str) -> ShellLexemes {
    let chars: Vec<char> = command.chars().collect();
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut has_current = false;
    let mut quote: Option<char> = None;
    let mut control_syntax = false;
    let mut malformed = false;
    let mut index = 0usize;

    fn push_token(tokens: &mut Vec<String>, current: &mut String, has_current: &mut bool) {
        if *has_current {
            tokens.push(std::mem::take(current));
        }
        *has_current = false;
    }

    while index < chars.len() {
        let c = chars[index];
        if quote == Some('\'') {
            if c == '\'' {
                quote = None;
            } else {
                current.push(c);
            }
            index += 1;
            continue;
        }
        if c == '\\' && quote != Some('\'') {
            let Some(next) = chars.get(index + 1) else {
                malformed = true;
                break;
            };
            current.push(*next);
            has_current = true;
            index += 2;
            continue;
        }
        if quote == Some('"') {
            if c == '"' {
                quote = None;
            } else if c == '$' || c == '`' {
                control_syntax = true;
            } else {
                current.push(c);
            }
            index += 1;
            continue;
        }
        if c == '\'' || c == '"' {
            quote = Some(c);
            has_current = true;
            index += 1;
            continue;
        }
        if c == '\n' || c == '\r' {
            control_syntax = true;
            push_token(&mut tokens, &mut current, &mut has_current);
            index += 1;
            continue;
        }
        if is_js_whitespace(c) {
            push_token(&mut tokens, &mut current, &mut has_current);
            index += 1;
            continue;
        }
        if matches!(c, ';' | '&' | '|' | '<' | '>' | '(' | ')' | '$' | '`') {
            control_syntax = true;
            index += 1;
            continue;
        }
        current.push(c);
        has_current = true;
        index += 1;
    }
    if quote.is_some() {
        malformed = true;
    }
    push_token(&mut tokens, &mut current, &mut has_current);
    ShellLexemes {
        tokens,
        control_syntax,
        malformed,
    }
}

fn executable_name(token: &str) -> String {
    let base = token
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(token)
        .to_lowercase();
    for suffix in [".exe", ".cmd", ".bat", ".ps1"] {
        if let Some(stripped) = base.strip_suffix(suffix) {
            return stripped.to_string();
        }
    }
    base
}

fn has_arbitrary_executable_path(token: &str) -> bool {
    if !token.contains('\\') && !token.contains('/') {
        return false;
    }
    let normalized = token.replace('\\', "/").to_lowercase();
    !(normalized.starts_with("/bin/")
        || normalized.starts_with("/usr/bin/")
        || normalized.starts_with("c:/windows/system32/"))
}

fn is_simple_read_only_executable(executable: &str) -> bool {
    matches!(
        executable,
        "basename"
            | "cat"
            | "cd"
            | "df"
            | "dirname"
            | "du"
            | "echo"
            | "false"
            | "file"
            | "grep"
            | "head"
            | "ls"
            | "printf"
            | "ps"
            | "pwd"
            | "readlink"
            | "realpath"
            | "stat"
            | "tail"
            | "test"
            | "true"
            | "type"
            | "uname"
            | "wc"
            | "which"
            | "whoami"
    )
}

fn is_git_read_only_subcommand(subcommand: &str) -> bool {
    matches!(
        subcommand,
        "blame" | "log" | "rev-parse" | "show" | "status"
    )
}

fn is_assignment_token(token: &str) -> bool {
    let mut chars = token.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '_') {
        return false;
    }
    let mut saw_equals = false;
    for c in chars {
        if c == '=' {
            saw_equals = true;
            break;
        }
        if !(c.is_ascii_alphanumeric() || c == '_') {
            return false;
        }
    }
    saw_equals
}

fn is_simple_read_only_command(tokens: &[String]) -> bool {
    if tokens.is_empty() {
        return true;
    }
    let executable_token = &tokens[0];
    if executable_token.is_empty()
        || is_assignment_token(executable_token)
        || has_arbitrary_executable_path(executable_token)
    {
        return false;
    }
    let executable = executable_name(executable_token);
    if executable == "git" {
        return tokens
            .get(1)
            .is_some_and(|subcommand| is_git_read_only_subcommand(&subcommand.to_lowercase()));
    }
    is_simple_read_only_executable(&executable)
}

/// Risk verdict for a raw shell command string. This is approval
/// classification, not sandboxing or proof of authorization: anything compound,
/// malformed, expanded, unknown, or capable of arbitrary execution fails closed;
/// only a small read-only allowlist can run without an approval prompt.
pub fn classify_shell_command(command: &str) -> ShellCommandClassification {
    if is_git_write_command(command) {
        return ShellCommandClassification {
            action: "git.write",
            dangerous: true,
        };
    }
    if is_device_write_command(command) || is_file_delete_command(command) {
        return ShellCommandClassification {
            action: "file.delete",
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
    let lexed = lex_shell_command(command);
    ShellCommandClassification {
        action: "shell.execute",
        dangerous: lexed.malformed
            || lexed.control_syntax
            || is_mutating_shell_command(&lexed.tokens.join(" "))
            || !is_simple_read_only_command(&lexed.tokens),
    }
}
