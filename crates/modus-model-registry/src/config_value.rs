//! pi-coding-agent `resolve-config-value.ts`: `models.json` / `auth.json` values that are shell
//! commands (`!cmd`), environment templates (`$NAME`, `${NAME}`, `$$`, `$!`) or literals.
//! Commands are never executed here: running them is a live, cached shell side effect.

use serde_json::{Map, Value};

/// Process environment lookup. pi treats empty values as unset.
pub type Env<'a> = &'a dyn Fn(&str) -> Option<String>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Part {
    Literal(String),
    Env(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reference {
    /// The full config value, including the leading `!`.
    Command(String),
    Template(Vec<Part>),
}

fn is_name_start(c: char) -> bool {
    c.is_ascii_alphabetic() || c == '_'
}

fn is_name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn is_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(is_name_start) && chars.all(is_name_char)
}

fn append_literal(parts: &mut Vec<Part>, value: &str) {
    if value.is_empty() {
        return;
    }
    if let Some(Part::Literal(previous)) = parts.last_mut() {
        previous.push_str(value);
    } else {
        parts.push(Part::Literal(value.to_string()));
    }
}

fn parse_template(config: &str) -> Vec<Part> {
    let mut parts = Vec::new();
    let mut index = 0;
    while index < config.len() {
        let Some(offset) = config[index..].find('$') else {
            append_literal(&mut parts, &config[index..]);
            break;
        };
        let dollar = index + offset;
        append_literal(&mut parts, &config[index..dollar]);
        let rest = &config[dollar + 1..];
        match rest.chars().next() {
            Some(next @ ('$' | '!')) => {
                append_literal(&mut parts, &next.to_string());
                index = dollar + 2;
            }
            Some('{') => match rest[1..].find('}') {
                None => {
                    append_literal(&mut parts, "$");
                    index = dollar + 1;
                }
                Some(end) => {
                    let name = &rest[1..1 + end];
                    if is_env_name(name) {
                        parts.push(Part::Env(name.to_string()));
                    } else {
                        append_literal(&mut parts, &config[dollar..dollar + end + 3]);
                    }
                    index = dollar + end + 3;
                }
            },
            Some(first) if is_name_start(first) => {
                let len = rest.find(|c: char| !is_name_char(c)).unwrap_or(rest.len());
                parts.push(Part::Env(rest[..len].to_string()));
                index = dollar + 1 + len;
            }
            _ => {
                append_literal(&mut parts, "$");
                index = dollar + 1;
            }
        }
    }
    parts
}

/// `parseConfigValueReference`.
pub fn parse(config: &str) -> Reference {
    if config.starts_with('!') {
        Reference::Command(config.to_string())
    } else {
        Reference::Template(parse_template(config))
    }
}

/// `resolveEnvConfigValue`: provider-scoped `auth.json` env first, then the process env.
pub fn resolve_env(
    name: &str,
    provider_env: Option<&Map<String, Value>>,
    env: Env,
) -> Option<String> {
    provider_env
        .and_then(|scoped| scoped.get(name))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| env(name).filter(|value| !value.is_empty()))
}

/// `getConfigValueEnvVarName`: the variable when the whole value is a single reference.
pub fn env_var_name(config: &str) -> Option<String> {
    match parse(config) {
        Reference::Template(parts) => match parts.as_slice() {
            [Part::Env(name)] => Some(name.clone()),
            _ => None,
        },
        Reference::Command(_) => None,
    }
}

/// `getConfigValueEnvVarNames`: distinct referenced variables in first-use order.
pub fn env_var_names(config: &str) -> Vec<String> {
    let Reference::Template(parts) = parse(config) else {
        return Vec::new();
    };
    let mut names: Vec<String> = Vec::new();
    for part in parts {
        if let Part::Env(name) = part
            && !names.contains(&name)
        {
            names.push(name);
        }
    }
    names
}

/// `getMissingConfigValueEnvVarNames`.
pub fn missing_env_var_names(
    config: &str,
    provider_env: Option<&Map<String, Value>>,
    env: Env,
) -> Vec<String> {
    env_var_names(config)
        .into_iter()
        .filter(|name| resolve_env(name, provider_env, env).is_none())
        .collect()
}

/// `isCommandConfigValue`.
pub fn is_command(config: &str) -> bool {
    config.starts_with('!')
}

/// `isConfigValueConfigured`: every referenced variable is set (commands count as configured).
pub fn is_configured(config: &str, provider_env: Option<&Map<String, Value>>, env: Env) -> bool {
    missing_env_var_names(config, provider_env, env).is_empty()
}

/// `resolveTemplate` for non-command values; `None` for commands or a missing variable.
pub fn resolve_template(
    config: &str,
    provider_env: Option<&Map<String, Value>>,
    env: Env,
) -> Option<String> {
    let Reference::Template(parts) = parse(config) else {
        return None;
    };
    let mut resolved = String::new();
    for part in parts {
        match part {
            Part::Literal(value) => resolved.push_str(&value),
            Part::Env(name) => resolved.push_str(&resolve_env(&name, provider_env, env)?),
        }
    }
    Some(resolved)
}

/// Error thrown by `resolveConfigValueOrThrow` when the value cannot be resolved.
pub fn resolve_error(
    config: &str,
    description: &str,
    provider_env: Option<&Map<String, Value>>,
    env: Env,
) -> String {
    if let Some(command) = config.strip_prefix('!') {
        return format!("Failed to resolve {description} from shell command: {command}");
    }
    let missing = missing_env_var_names(config, provider_env, env);
    match missing.len() {
        0 => format!("Failed to resolve {description}"),
        1 => format!(
            "Failed to resolve {description} from environment variable: {}",
            missing[0]
        ),
        _ => format!(
            "Failed to resolve {description} from environment variables: {}",
            missing.join(", ")
        ),
    }
}
