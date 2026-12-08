//! Pure read-only shell inspection recognition for QA invalidation decisions.

use crate::js::{is_js_whitespace, trim};

const EXPANSION_CHARACTERS: &[char] = &['$', '`', '*', '?', '[', ']', '{', '}', '(', ')', '~'];

fn read_only_shell_tokens(command: Option<&str>) -> Option<Vec<String>> {
    let text = trim(command?);
    if text.is_empty() {
        return None;
    }
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote = None;
    let mut has_token = false;
    for character in text.chars() {
        if let Some(active_quote) = quote {
            if character == active_quote {
                quote = None;
            } else {
                if active_quote == '"' && (character == '$' || character == '`') {
                    return None;
                }
                current.push(character);
            }
            continue;
        }
        if character == '\'' || character == '"' {
            quote = Some(character);
            has_token = true;
            continue;
        }
        if is_js_whitespace(character) {
            if has_token || !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
            has_token = false;
            continue;
        }
        if matches!(
            character,
            '"' | '\'' | '&' | ';' | '|' | '<' | '>' | '\n' | '\r'
        ) || EXPANSION_CHARACTERS.contains(&character)
        {
            return None;
        }
        current.push(character);
    }
    if quote.is_some() {
        return None;
    }
    if has_token || !current.is_empty() {
        tokens.push(current);
    }
    if tokens.is_empty() {
        None
    } else {
        Some(tokens)
    }
}

#[derive(Clone, Copy)]
enum GitValuePattern {
    Color,
    NumericWidth,
    Date,
    NonSpace,
    PorcelainVersion,
    UntrackedFiles,
}

impl GitValuePattern {
    fn matches(self, value: &str) -> bool {
        match self {
            Self::Color => matches!(value, "always" | "auto" | "never"),
            Self::NumericWidth => {
                (1..=4).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_digit())
            }
            // These JavaScript regexes lack `u`, so ignore-case folding is ASCII-only.
            Self::Date => {
                !value.is_empty()
                    && value
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '+' | '-'))
            }
            Self::NonSpace => !value.is_empty() && !value.chars().any(is_js_whitespace),
            Self::PorcelainVersion => matches!(value, "v1" | "v2"),
            Self::UntrackedFiles => matches!(value, "no" | "normal" | "all"),
        }
    }
}

#[derive(Clone, Copy)]
enum GitReadOnlyFlagRule {
    Boolean,
    OptionalInlineValue(GitValuePattern),
    Value(GitValuePattern),
}

type GitFlagRules = &'static [(&'static str, GitReadOnlyFlagRule)];
use GitReadOnlyFlagRule::{Boolean as B, OptionalInlineValue as O, Value as V};
use GitValuePattern::{
    Color as C, Date as D, NonSpace as S, NumericWidth as N, PorcelainVersion as P,
    UntrackedFiles as U,
};

const GIT_DIFF_READ_ONLY_FLAGS: GitFlagRules = &[
    ("--stat", B),
    ("--name-only", B),
    ("--name-status", B),
    ("--numstat", B),
    ("--shortstat", B),
    ("--summary", B),
    ("--compact-summary", B),
    ("--raw", B),
    ("--patch", B),
    ("-p", B),
    ("--no-patch", B),
    ("--cached", B),
    ("--staged", B),
    ("--merge-base", B),
    ("--no-color", B),
    ("--binary", B),
    ("--text", B),
    ("--ignore-space-change", B),
    ("--ignore-all-space", B),
    ("--ignore-blank-lines", B),
    ("--find-renames", B),
    ("--no-renames", B),
    ("--check", B),
    ("--exit-code", B),
    ("--quiet", B),
    ("--relative", B),
    ("--no-prefix", B),
    ("--color", V(C)),
    ("--unified", V(N)),
    ("-U", V(N)),
];

const GIT_STATUS_READ_ONLY_FLAGS: GitFlagRules = &[
    ("--short", B),
    ("-s", B),
    ("--branch", B),
    ("-b", B),
    ("--long", B),
    ("--porcelain", O(P)),
    ("--show-stash", B),
    ("--ahead-behind", B),
    ("--no-ahead-behind", B),
    ("--renames", B),
    ("--no-renames", B),
    ("--ignored", B),
    ("-z", B),
    ("--verbose", B),
    ("-v", B),
    ("--column", B),
    ("--no-column", B),
    ("--untracked-files", V(U)),
    ("-u", V(U)),
];

const GIT_LOG_READ_ONLY_FLAGS: GitFlagRules = &[
    ("--oneline", B),
    ("--decorate", B),
    ("--no-decorate", B),
    ("--graph", B),
    ("--all", B),
    ("--stat", B),
    ("--name-only", B),
    ("--name-status", B),
    ("--numstat", B),
    ("--shortstat", B),
    ("--summary", B),
    ("--patch", B),
    ("-p", B),
    ("--no-patch", B),
    ("--follow", B),
    ("--first-parent", B),
    ("--reverse", B),
    ("--no-color", B),
    ("--date", V(D)),
    ("--format", V(S)),
    ("--pretty", V(S)),
    ("--max-count", V(N)),
    ("-n", V(N)),
    ("--since", V(S)),
    ("--until", V(S)),
    ("--author", V(S)),
    ("--grep", V(S)),
];

const GIT_SHOW_READ_ONLY_FLAGS: GitFlagRules = &[
    ("--stat", B),
    ("--name-only", B),
    ("--name-status", B),
    ("--numstat", B),
    ("--shortstat", B),
    ("--summary", B),
    ("--compact-summary", B),
    ("--raw", B),
    ("--patch", B),
    ("-p", B),
    ("--no-patch", B),
    ("--cached", B),
    ("--staged", B),
    ("--merge-base", B),
    ("--no-color", B),
    ("--binary", B),
    ("--text", B),
    ("--ignore-space-change", B),
    ("--ignore-all-space", B),
    ("--ignore-blank-lines", B),
    ("--find-renames", B),
    ("--no-renames", B),
    ("--check", B),
    ("--exit-code", B),
    ("--quiet", B),
    ("--relative", B),
    ("--no-prefix", B),
    ("--color", V(C)),
    ("--unified", V(N)),
    ("-U", V(N)),
    ("--oneline", B),
    ("--decorate", B),
    ("--no-decorate", B),
    ("--date", V(D)),
    ("--format", V(S)),
    ("--pretty", V(S)),
];

fn numeric_short(argument: &str) -> bool {
    argument.len() >= 2
        && argument.len() <= 5
        && argument.starts_with('-')
        && argument[1..].bytes().all(|byte| byte.is_ascii_digit())
}

fn parse_git_readonly_arguments(
    arguments: &[String],
    rules: GitFlagRules,
    allow_numeric_short: bool,
) -> bool {
    let mut index = 0;
    while index < arguments.len() {
        let argument = &arguments[index];
        if argument.is_empty() {
            return false;
        }
        if argument == "--" {
            index += 1;
            continue;
        }
        if !argument.starts_with('-') {
            index += 1;
            continue;
        }
        if allow_numeric_short && numeric_short(argument) {
            index += 1;
            continue;
        }
        let equals = argument.find('=');
        let flag = equals.map_or(argument.as_str(), |position| &argument[..position]);
        let inline_value = equals.map(|position| &argument[position + 1..]);
        let Some(rule) = rules
            .iter()
            .find_map(|(name, rule)| (*name == flag).then_some(*rule))
        else {
            return false;
        };
        match rule {
            GitReadOnlyFlagRule::Boolean => {
                if inline_value.is_some() {
                    return false;
                }
            }
            GitReadOnlyFlagRule::OptionalInlineValue(pattern) => {
                if let Some(value) = inline_value
                    && !pattern.matches(value)
                {
                    return false;
                }
            }
            GitReadOnlyFlagRule::Value(pattern) => {
                let (value, consumed_next) = if let Some(value) = inline_value {
                    (value, false)
                } else if let Some(value) = arguments.get(index + 1) {
                    (value.as_str(), true)
                } else {
                    return false;
                };
                if value.is_empty() || value.starts_with('-') || !pattern.matches(value) {
                    return false;
                }
                if consumed_next {
                    index += 1;
                }
            }
        }
        index += 1;
    }
    true
}

/// Recognize the small read-only inspection command set exactly like the TypeScript helper.
pub fn recognize_readonly_inspection_command(tool_name: &str, command: Option<&str>) -> bool {
    if tool_name != "bash" && tool_name != "terminal_run" {
        return false;
    }
    let Some(tokens) = read_only_shell_tokens(command) else {
        return false;
    };
    const READ_ONLY_BINARIES: &[&str] = &[
        "cat", "echo", "file", "grep", "head", "ls", "pwd", "tail", "wc", "which",
    ];
    if READ_ONLY_BINARIES.contains(&tokens[0].as_str()) {
        return true;
    }
    if tokens[0] == "find" {
        return !tokens.iter().any(|token| {
            matches!(
                token.as_str(),
                "-delete"
                    | "-exec"
                    | "-execdir"
                    | "-ok"
                    | "-okdir"
                    | "-fls"
                    | "-fprint"
                    | "-fprintf"
            )
        });
    }
    if tokens[0] != "git" {
        return false;
    }
    let subcommand = tokens.get(1).map_or("", String::as_str);
    let arguments = if tokens.len() > 2 { &tokens[2..] } else { &[] };
    match subcommand {
        "status" => parse_git_readonly_arguments(arguments, GIT_STATUS_READ_ONLY_FLAGS, false),
        "diff" => parse_git_readonly_arguments(arguments, GIT_DIFF_READ_ONLY_FLAGS, false),
        "log" => parse_git_readonly_arguments(arguments, GIT_LOG_READ_ONLY_FLAGS, true),
        "show" => parse_git_readonly_arguments(arguments, GIT_SHOW_READ_ONLY_FLAGS, false),
        _ => false,
    }
}
