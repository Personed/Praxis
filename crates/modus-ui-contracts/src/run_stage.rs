use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

const MAX_DETAIL_UTF16_UNITS: usize = 80;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RunStage {
    Working,
    Thinking,
    Writing,
    RunningCommand { command: String },
    RunningTool { tool: String },
    UsingMcp { server: String, tool: String },
    Editing { file: String },
    Reading { file: String },
    Searching,
    SpawningSubagent,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct RunStageText {
    pub key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vars: Option<BTreeMap<String, String>>,
}

fn clip(text: &str) -> String {
    let one_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let units: Vec<u16> = one_line.encode_utf16().collect();
    if units.len() > MAX_DETAIL_UTF16_UNITS {
        let mut clipped = String::from_utf16_lossy(&units[..MAX_DETAIL_UTF16_UNITS - 1]);
        clipped.push('…');
        clipped
    } else {
        one_line
    }
}

fn string_arg<'a>(args: Option<&'a Value>, keys: &[&str]) -> Option<&'a str> {
    let object = args?.as_object()?;
    keys.iter().find_map(|key| {
        object
            .get(*key)
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
    })
}

fn base_name(path: &str) -> &str {
    path.split(['\\', '/'])
        .filter(|part| !part.is_empty())
        .last()
        .unwrap_or(path)
}

pub fn tool_stage(tool_name: &str, args: Option<&Value>) -> RunStage {
    match tool_name {
        "bash" => string_arg(args, &["command", "cmd"]).map_or(
            RunStage::RunningTool {
                tool: "bash".to_string(),
            },
            |command| RunStage::RunningCommand {
                command: clip(command),
            },
        ),
        "edit" | "write" => string_arg(args, &["path", "file_path", "filePath"]).map_or(
            RunStage::RunningTool {
                tool: tool_name.to_string(),
            },
            |path| RunStage::Editing {
                file: clip(base_name(path)),
            },
        ),
        "read" => string_arg(args, &["path", "file_path", "filePath"]).map_or(
            RunStage::RunningTool {
                tool: tool_name.to_string(),
            },
            |path| RunStage::Reading {
                file: clip(base_name(path)),
            },
        ),
        "grep" | "find" | "ls" => RunStage::Searching,
        "task" => RunStage::SpawningSubagent,
        _ => RunStage::RunningTool {
            tool: clip(tool_name),
        },
    }
}

fn event_object(item: &Value) -> Option<&serde_json::Map<String, Value>> {
    item.get("event").and_then(Value::as_object)
}

fn event_field<'a>(event: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a Value> {
    event.get(key)
}

pub fn current_run_stage(events: &[Value]) -> RunStage {
    let mut ended = HashSet::new();
    let mut after_tool = false;
    macro_rules! settle {
        ($fallback:expr) => {
            if after_tool {
                RunStage::Thinking
            } else {
                $fallback
            }
        };
    }

    for item in events.iter().rev() {
        let Some(event) = event_object(item) else {
            continue;
        };
        let Some(kind) = event.get("type").and_then(Value::as_str) else {
            continue;
        };
        match kind {
            "run.started" => return settle!(RunStage::Working),
            "tool.ended" => {
                if let Some(id) = event_field(event, "toolCallId").and_then(Value::as_str) {
                    ended.insert(id.to_string());
                }
                after_tool = true;
            }
            "tool.started" | "tool.delta" => {
                let id = event_field(event, "toolCallId").and_then(Value::as_str);
                if !id.is_some_and(|id| ended.contains(id)) {
                    if let Some(mcp) = event_field(event, "mcp").and_then(Value::as_object) {
                        let server = mcp.get("server").and_then(Value::as_str).unwrap_or("");
                        let tool = mcp.get("tool").and_then(Value::as_str).unwrap_or("");
                        return RunStage::UsingMcp {
                            server: clip(server),
                            tool: clip(tool),
                        };
                    }
                    let tool_name = event_field(event, "toolName")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    return tool_stage(tool_name, event_field(event, "args"));
                }
            }
            "subagent.started" => return settle!(RunStage::SpawningSubagent),
            "thinking.delta" | "thinking.completed" => return RunStage::Thinking,
            "message.delta" => return settle!(RunStage::Writing),
            "message.started" => {
                if event_field(event, "role").and_then(Value::as_str) == Some("user") {
                    return settle!(RunStage::Working);
                }
            }
            _ => {}
        }
    }
    settle!(RunStage::Working)
}

pub fn run_stage_text(stage: &RunStage) -> RunStageText {
    let mut vars = BTreeMap::new();
    let key = match stage {
        RunStage::RunningCommand { command } => {
            vars.insert("command".to_string(), command.clone());
            "shell.run.runningCommand"
        }
        RunStage::UsingMcp { server, tool } => {
            vars.insert("server".to_string(), server.clone());
            vars.insert("tool".to_string(), tool.clone());
            "shell.run.usingMcp"
        }
        RunStage::RunningTool { tool } => {
            vars.insert("tool".to_string(), tool.clone());
            "shell.run.runningTool"
        }
        RunStage::Editing { file } => {
            vars.insert("file".to_string(), file.clone());
            "shell.run.editing"
        }
        RunStage::Reading { file } => {
            vars.insert("file".to_string(), file.clone());
            "shell.run.reading"
        }
        RunStage::Working => "shell.run.working",
        RunStage::Thinking => "shell.run.thinking",
        RunStage::Writing => "shell.run.writing",
        RunStage::Searching => "shell.run.searching",
        RunStage::SpawningSubagent => "shell.run.spawningSubagent",
    };
    RunStageText {
        key: key.to_string(),
        vars: (!vars.is_empty()).then_some(vars),
    }
}
