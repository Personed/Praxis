//! Port of `terminal/agent-command-policy.ts` plus the agent command
//! environment and default-shell selection from `terminal-service.ts`.

use crate::output::shell_command_args;
use crate::text::js_split_whitespace;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Windows,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlledNpmCheck {
    pub script: &'static str,
    pub workspace: Option<String>,
}

const CONTROLLED_SCRIPTS: [&str; 4] = ["test", "typecheck", "lint", "build"];

fn valid_workspace(name: &str) -> bool {
    fn component(s: &str) -> bool {
        let mut bytes = s.bytes();
        bytes
            .next()
            .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            && bytes.all(|b| {
                b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
            })
    }
    name.len() <= 214
        && match name.strip_prefix('@') {
            Some(scoped) => scoped
                .split_once('/')
                .is_some_and(|(scope, package)| component(scope) && component(package)),
            None => component(name),
        }
}

/// `parseControlledNpmCheck`.
pub fn parse_controlled_npm_check(command: &str) -> Option<ControlledNpmCheck> {
    if command.chars().any(|c| {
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
                | '\''
                | '"'
                | ';'
                | '&'
                | '|'
                | '<'
                | '>'
                | '\n'
                | '\r'
        )
    }) {
        return None;
    }
    let tokens: Vec<&str> = js_split_whitespace(command).collect();
    if tokens.first() != Some(&"npm") {
        return None;
    }
    let mut cursor = 1;
    let mut workspace: Option<&str> = None;
    if let Some(option) = tokens.get(cursor).copied() {
        if option == "--workspace" || option == "-w" {
            workspace = tokens.get(cursor + 1).copied();
            cursor += 2;
        } else if option.starts_with("--workspace=") || option.starts_with("-w=") {
            workspace = option.find('=').map(|index| &option[index + 1..]);
            cursor += 1;
        }
    }
    if cursor > 1 && !workspace.is_some_and(valid_workspace) {
        return None;
    }
    if tokens.get(cursor) == Some(&"run") {
        cursor += 1;
    }
    let script = tokens.get(cursor).copied()?;
    if tokens.len() != cursor + 1 {
        return None;
    }
    let script = CONTROLLED_SCRIPTS
        .into_iter()
        .find(|candidate| *candidate == script)?;
    Some(ControlledNpmCheck {
        script,
        workspace: workspace.map(str::to_owned),
    })
}

/// `controlledNpmScriptShell`: closed on Windows.
pub fn controlled_npm_script_shell(platform: Platform) -> Option<&'static str> {
    match platform {
        Platform::Windows => None,
        Platform::Other => Some("/bin/sh"),
    }
}

fn quote_posix(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// POSIX `path.resolve(cwd)` against `process_cwd`.
pub fn posix_resolve(process_cwd: &str, path: &str) -> String {
    let joined = if path.starts_with('/') {
        path.to_string()
    } else {
        format!("{process_cwd}/{path}")
    };
    let mut segments: Vec<&str> = Vec::new();
    for segment in joined.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop();
            }
            other => segments.push(other),
        }
    }
    format!("/{}", segments.join("/"))
}

/// `controlledAgentCommand`.
pub fn controlled_agent_command(
    command: &str,
    cwd: &str,
    platform: Platform,
    process_cwd: &str,
) -> String {
    let (Some(invocation), Some(script_shell)) = (
        parse_controlled_npm_check(command),
        controlled_npm_script_shell(platform),
    ) else {
        return command.to_string();
    };
    let mut options = vec![
        format!("--prefix={}", quote_posix(&posix_resolve(process_cwd, cwd))),
        "--global=false".to_string(),
        format!("--script-shell={}", quote_posix(script_shell)),
    ];
    if let Some(workspace) = invocation.workspace {
        options.push("--workspaces=true".into());
        options.push("--include-workspace-root=false".into());
        options.push(format!("--workspace={workspace}"));
    } else {
        options.push("--workspaces=false".into());
    }
    format!("npm {} run {}", options.join(" "), invocation.script)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandExecution {
    pub shell: String,
    pub args: Vec<String>,
}

/// `agentCommandExecution`.
pub fn agent_command_execution(
    command: &str,
    cwd: &str,
    default_shell: &str,
    platform: Platform,
    process_cwd: &str,
) -> CommandExecution {
    let execution_command = controlled_agent_command(command, cwd, platform, process_cwd);
    if execution_command != command {
        CommandExecution {
            shell: "/bin/sh".into(),
            args: vec!["-c".into(), execution_command],
        }
    } else {
        CommandExecution {
            shell: default_shell.to_string(),
            args: shell_command_args(default_shell, command, true),
        }
    }
}

/// `AGENT_COMMAND_ENV`, in TypeScript object-literal order.
pub fn agent_command_env(platform: Platform) -> Vec<(String, String)> {
    let mut env: Vec<(&str, &str)> = vec![
        ("CI", "1"),
        ("NO_COLOR", "1"),
        ("FORCE_COLOR", "0"),
        ("npm_config_progress", "false"),
        ("npm_config_fund", "false"),
        ("npm_config_audit", "false"),
        ("npm_config_color", "false"),
    ];
    if let Some(shell) = controlled_npm_script_shell(platform) {
        env.push(("npm_config_script_shell", shell));
    }
    env.extend([
        ("PIP_PROGRESS_BAR", "off"),
        ("PIP_NO_INPUT", "1"),
        ("PYTHONUTF8", "1"),
        ("PYTHONIOENCODING", "utf-8"),
        ("PAGER", "cat"),
        ("GIT_PAGER", "cat"),
        ("GIT_TERMINAL_PROMPT", "0"),
    ]);
    env.into_iter()
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .collect()
}

/// `defaultShell`: `MODUS_DEFAULT_SHELL`, then `pwsh.exe` on PATH /
/// `powershell.exe` on Windows, else `$SHELL` or `bash`. Empty env values are
/// treated as unset for the override, like the TypeScript truthiness check.
pub fn default_shell(
    platform: Platform,
    modus_default_shell: Option<&str>,
    shell_env: Option<&str>,
    resolve_on_path: impl Fn(&str) -> Option<String>,
) -> String {
    if let Some(shell) = modus_default_shell.filter(|value| !value.is_empty()) {
        return shell.to_string();
    }
    match platform {
        Platform::Windows => {
            resolve_on_path("pwsh.exe").unwrap_or_else(|| "powershell.exe".to_string())
        }
        Platform::Other => shell_env.unwrap_or("bash").to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_exact_controlled_npm_checks() {
        let check = |command: &str| {
            parse_controlled_npm_check(command).map(|c| (c.script, c.workspace.is_some()))
        };
        assert_eq!(check("npm test"), Some(("test", false)));
        assert_eq!(check("  npm   run   lint "), Some(("lint", false)));
        assert_eq!(
            check("npm --workspace @modus/desktop run typecheck"),
            Some(("typecheck", true))
        );
        assert_eq!(check("npm -w=@modus/desktop build"), Some(("build", true)));
        assert_eq!(check("npm --workspace=other test"), Some(("test", true)));
        assert_eq!(check("npm -w=../outside test"), None);
        assert_eq!(check("npm -w=--prefix test"), None);
        assert_eq!(check("npm --workspace"), None);
        assert_eq!(check("npm run dev"), None);
        assert_eq!(check("npm test -- --watch"), None);
        assert_eq!(check("npm test; rm -rf /"), None);
        assert_eq!(check("npx test"), None);
        assert_eq!(check(""), None);
    }

    #[test]
    fn rewrites_controlled_commands_with_cli_precedence() {
        assert_eq!(
            controlled_agent_command("npm test", "/repo/./a/../b/", Platform::Other, "/x"),
            "npm --prefix='/repo/b' --global=false --script-shell='/bin/sh' --workspaces=false run test"
        );
        assert_eq!(
            controlled_agent_command(
                "npm -w @modus/desktop lint",
                "rel",
                Platform::Other,
                "/home/o'k"
            ),
            "npm --prefix='/home/o'\\''k/rel' --global=false --script-shell='/bin/sh' --workspaces=true --include-workspace-root=false --workspace=@modus/desktop run lint"
        );
        assert_eq!(
            controlled_agent_command("npm test", "C:/repo", Platform::Windows, "C:/"),
            "npm test"
        );
    }

    #[test]
    fn selects_execution_shell() {
        assert_eq!(
            agent_command_execution("npm test", "/r", "/bin/zsh", Platform::Other, "/"),
            CommandExecution {
                shell: "/bin/sh".into(),
                args: vec![
                    "-c".into(),
                    "npm --prefix='/r' --global=false --script-shell='/bin/sh' --workspaces=false run test".into()
                ],
            }
        );
        assert_eq!(
            agent_command_execution("echo hi", "/r", "/bin/zsh", Platform::Other, "/"),
            CommandExecution {
                shell: "/bin/zsh".into(),
                args: vec!["-lc".into(), "echo hi".into()],
            }
        );
    }

    #[test]
    fn agent_env_keeps_typescript_order() {
        let keys: Vec<String> = agent_command_env(Platform::Other)
            .into_iter()
            .map(|(key, _)| key)
            .collect();
        assert_eq!(keys[7], "npm_config_script_shell");
        assert_eq!(keys.len(), 15);
        assert!(
            !agent_command_env(Platform::Windows)
                .iter()
                .any(|(key, _)| key == "npm_config_script_shell")
        );
    }

    #[test]
    fn default_shell_resolution() {
        assert_eq!(
            default_shell(Platform::Other, Some("fish"), Some("/bin/zsh"), |_| None),
            "fish"
        );
        assert_eq!(
            default_shell(Platform::Other, Some(""), Some("/bin/zsh"), |_| None),
            "/bin/zsh"
        );
        assert_eq!(default_shell(Platform::Other, None, None, |_| None), "bash");
        assert_eq!(
            default_shell(Platform::Windows, None, None, |_| Some(
                "C:/pwsh.exe".into()
            )),
            "C:/pwsh.exe"
        );
        assert_eq!(
            default_shell(Platform::Windows, None, None, |_| None),
            "powershell.exe"
        );
    }
}
