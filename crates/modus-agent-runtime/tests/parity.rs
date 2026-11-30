//! Parity with the TypeScript runtime helpers. The fixtures are generated from
//! (and re-checked against) the TypeScript implementation by
//! `apps/desktop/src/main/agent/agent-runtime-rust-parity.test.ts`.

use std::cell::Cell;

use modus_agent_runtime::active_tool_resolution::{
    ActiveToolResolutionFacts, resolve_active_tool_names,
};
use modus_agent_runtime::event_normalizer::PiEventNormalizer;
use modus_agent_runtime::shell_command::classify_shell_command;
use modus_agent_runtime::tool_filter::{
    TurnToolDecision, disallowed_tool_reason, filtered_turn_tool_names, grow_only_tool_names,
};
use modus_agent_runtime::tool_registry::{
    ToolDescriptor, capabilities_for, is_read_only_safe, matches_selector, resolve_active_tools,
};
use modus_agent_runtime::turn_model::{
    TurnModelChoice, TurnModelDeps, TurnModelError, resolve_agent_turn_model,
    resolve_explicit_turn_model, resolve_turn_model, user_turn_prompt_input,
};
use serde_json::Value;

fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn pi_event_normalizer_matches_typescript() {
    let fixture = fixture("pi-event-normalizer.json");
    let mut steps = 0;
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let mut normalizer = PiEventNormalizer::new(
            case["sessionId"].as_str().unwrap(),
            case["idPrefix"].as_str().unwrap(),
        );
        let now = case["nowMs"].as_f64().unwrap();
        for (index, step) in case["steps"].as_array().unwrap().iter().enumerate() {
            let actual = normalizer.normalize(
                &step["event"],
                step.get("runId").and_then(Value::as_str),
                now,
            );
            if step.get("throws") == Some(&Value::Bool(true)) {
                assert!(
                    actual.is_err(),
                    "{name} step {index}: expected a TypeError, got {actual:?}"
                );
            } else {
                let actual = Value::Array(
                    actual.unwrap_or_else(|error| panic!("{name} step {index}: {error}")),
                );
                // Serialized comparison also pins key order.
                assert_eq!(
                    serde_json::to_string(&actual).unwrap(),
                    serde_json::to_string(&step["expected"]).unwrap(),
                    "{name} step {index}"
                );
            }
            steps += 1;
        }
    }
    assert!(steps > 60);
}

struct Deps<'a> {
    row: &'a Value,
    default_calls: Cell<usize>,
}

impl TurnModelDeps for Deps<'_> {
    fn default_model_id(&self) -> Option<String> {
        self.default_calls.set(self.default_calls.get() + 1);
        self.row["deps"]
            .get("defaultModelId")
            .and_then(Value::as_str)
            .map(str::to_owned)
    }
    fn is_usable(&self, model_id: &str) -> bool {
        self.row["deps"]["usable"]
            .as_array()
            .unwrap()
            .iter()
            .any(|id| id == model_id)
    }
}

fn deps(row: &Value) -> Deps<'_> {
    Deps {
        row,
        default_calls: Cell::new(0),
    }
}

fn candidate<'a>(row: &'a Value, key: &str) -> Option<&'a str> {
    row.get(key).and_then(Value::as_str)
}

fn check<T>(row: &Value, actual: Result<T, TurnModelError>, to_value: impl Fn(T) -> Value) {
    match (actual, row.get("error")) {
        (Err(error), Some(expected)) => {
            assert_eq!(error.to_string(), expected.as_str().unwrap(), "{row}")
        }
        (Ok(value), None) => assert_eq!(to_value(value), row["result"], "{row}"),
        (actual, _) => panic!(
            "{row}: mismatched outcome, Rust returned error={}",
            actual.is_err()
        ),
    }
}

fn optional(value: Option<String>) -> Value {
    value.map_or_else(|| Value::String("undefined".to_owned()), Value::String)
}

#[test]
fn turn_model_resolution_matches_typescript() {
    let fixture = fixture("turn-model.json");
    for row in fixture["resolveTurnModel"].as_array().unwrap() {
        check(
            row,
            resolve_turn_model(candidate(row, "candidate"), &deps(row)),
            Value::String,
        );
    }
    for row in fixture["resolveExplicitTurnModel"].as_array().unwrap() {
        let deps = deps(row);
        check(
            row,
            resolve_explicit_turn_model(candidate(row, "candidate"), &deps),
            optional,
        );
        assert_eq!(
            deps.default_calls.get(),
            0,
            "explicit resolution never reads the default: {row}"
        );
    }
    for row in fixture["resolveAgentTurnModel"].as_array().unwrap() {
        let actual = resolve_agent_turn_model(
            candidate(row, "agentModelId"),
            candidate(row, "sessionModelId"),
            row["isAgentSession"].as_bool().unwrap(),
            &deps(row),
        );
        check(row, actual, |choice| {
            choice
                .to_value()
                .unwrap_or_else(|| Value::String("undefined".to_owned()))
        });
    }
    for row in fixture["userTurnPromptInput"].as_array().unwrap() {
        let choice = match row.get("turnModelId") {
            None => TurnModelChoice::Restore,
            Some(Value::Null) => TurnModelChoice::AppDefault,
            Some(model) => TurnModelChoice::Model(model.as_str().unwrap().to_owned()),
        };
        let actual = Value::Object(user_turn_prompt_input(
            row["parsed"].as_object().unwrap(),
            &choice,
        ));
        assert_eq!(
            serde_json::to_string(&actual).unwrap(),
            serde_json::to_string(&row["expected"]).unwrap(),
            "{row}"
        );
    }
}

fn string_vec(row: &Value, key: &str) -> Vec<String> {
    row[key]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn tool_filter_decisions_match_typescript() {
    let fixture = fixture("tool-filter.json");
    for row in fixture["growOnlyToolNames"].as_array().unwrap() {
        let previous = row.get("previous").map(|_| string_vec(row, "previous"));
        let actual = grow_only_tool_names(previous.as_deref(), &string_vec(row, "allowed"));
        assert_eq!(actual, string_vec(row, "expected"), "{row}");
    }
    for row in fixture["filteredTurnToolNames"].as_array().unwrap() {
        let decision = match row["mode"].as_str().unwrap() {
            "off" => TurnToolDecision::Off,
            "fallback" => TurnToolDecision::Fallback,
            "on" => TurnToolDecision::On {
                selected: string_vec(row, "selected"),
            },
            mode => panic!("unknown mode {mode}: {row}"),
        };
        let actual = filtered_turn_tool_names(&string_vec(row, "allowed"), &decision);
        assert_eq!(actual, string_vec(row, "expected"), "{row}");
    }
    for row in fixture["disallowedToolReason"].as_array().unwrap() {
        let actual = disallowed_tool_reason(
            row["toolName"].as_str().unwrap(),
            row["profile"].as_str().unwrap(),
            &string_vec(row, "allowed"),
            &string_vec(row, "allowedOutsidePlan"),
        );
        assert_eq!(actual, row["expected"].as_str().unwrap(), "{row}");
    }
}

#[test]
fn shell_command_classification_matches_typescript() {
    let fixture = fixture("shell-command.json");
    for row in fixture["classifyShellCommand"].as_array().unwrap() {
        let actual = classify_shell_command(row["command"].as_str().unwrap());
        assert_eq!(
            actual.action,
            row["expected"]["action"].as_str().unwrap(),
            "{} action",
            row["name"].as_str().unwrap()
        );
        assert_eq!(
            actual.dangerous,
            row["expected"]["dangerous"].as_bool().unwrap(),
            "{} dangerous",
            row["name"].as_str().unwrap()
        );
    }
}

fn registry_entries(fixture: &Value) -> Vec<ToolDescriptor> {
    fixture["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| ToolDescriptor {
            name: entry["name"].as_str().unwrap().to_owned(),
            profiles: entry["profiles"]
                .as_array()
                .unwrap()
                .iter()
                .map(|profile| profile.as_str().unwrap().to_owned())
                .collect(),
            capabilities: entry.get("capabilities").map(|capabilities| {
                capabilities
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|capability| capability.as_str().unwrap().to_owned())
                    .collect()
            }),
            read_only: entry.get("readOnly").and_then(Value::as_bool),
            permission_danger: entry["permission"]["danger"].as_str().unwrap().to_owned(),
        })
        .collect()
}

#[test]
fn tool_registry_decisions_match_typescript() {
    let fixture = fixture("tool-registry.json");
    let entries = registry_entries(&fixture);
    for row in fixture["resolveActiveTools"].as_array().unwrap() {
        let strings = |key: &str| {
            row[key]
                .as_array()
                .unwrap()
                .iter()
                .map(|value| value.as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            resolve_active_tools(
                &entries,
                row["profile"].as_str().unwrap(),
                &strings("enable"),
                &strings("disable"),
            ),
            strings("expected"),
            "{}",
            row["name"].as_str().unwrap()
        );
    }
    for row in fixture["capabilitiesFor"].as_array().unwrap() {
        let expected = row["expected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        assert_eq!(
            capabilities_for(&entries, row["tool"].as_str().unwrap()),
            expected,
            "{}",
            row["name"].as_str().unwrap()
        );
    }
    for row in fixture["isReadOnlySafe"].as_array().unwrap() {
        assert_eq!(
            is_read_only_safe(&entries, row["tool"].as_str().unwrap()),
            row["expected"].as_bool().unwrap(),
            "{}",
            row["name"].as_str().unwrap()
        );
    }
    for row in fixture["matchesSelector"].as_array().unwrap() {
        assert_eq!(
            matches_selector(
                &entries,
                row["tool"].as_str().unwrap(),
                row["selector"].as_str().unwrap(),
            ),
            row["expected"].as_bool().unwrap(),
            "{}",
            row["name"].as_str().unwrap()
        );
    }
}

fn optional_strings(value: Option<&Value>) -> Option<Vec<String>> {
    value.map(|values| {
        values
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap().to_owned())
            .collect()
    })
}

fn active_tool_facts(row: &Value) -> ActiveToolResolutionFacts {
    let facts = &row["facts"];
    ActiveToolResolutionFacts {
        parent_session: facts["parentSession"].as_bool().unwrap(),
        subagent_role: facts
            .get("subagentRole")
            .and_then(Value::as_str)
            .map(str::to_owned),
        subagent_tools: optional_strings(facts.get("subagentTools")),
        subagent_disallowed_tools: optional_strings(facts.get("subagentDisallowedTools"))
            .unwrap_or_default(),
        allowlisted_mcp_names: optional_strings(facts.get("allowlistedMcpNames"))
            .unwrap_or_default(),
        turn_tool_filter_enabled: facts["turnToolFilterEnabled"].as_bool().unwrap(),
        goal_tools_active: facts["goalToolsActive"].as_bool().unwrap(),
        subagent_read_only: facts["subagentReadOnly"].as_bool().unwrap(),
    }
}

#[test]
fn active_tool_resolution_matches_typescript() {
    let fixture = fixture("active-tool-resolution.json");
    let entries = registry_entries(&fixture);
    for row in fixture["resolveActiveToolNames"].as_array().unwrap() {
        let expected = row["expected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        assert_eq!(
            resolve_active_tool_names(
                &entries,
                row["profile"].as_str().unwrap(),
                &active_tool_facts(row),
            ),
            expected,
            "{}",
            row["name"].as_str().unwrap()
        );
    }
}
