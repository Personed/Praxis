//! Which model a user (1:1) or group-room turn runs on.
//!
//! Port of `apps/desktop/src/main/agent/user-turn-model.ts`. A stored session or
//! agent choice is authoritative; the app default is only considered when no
//! choice exists, and an unavailable choice fails without substituting a model.
//! The renderer's `model`/`thinkingLevel`/`thinkingVariant` are ignored.

use std::fmt;

use serde_json::{Map, Value};

pub const NO_DEFAULT_MODEL_MESSAGE: &str =
    "No model is configured. Connect a provider in Settings first.";

/// Live model-registry lookups (`TurnModelDeps`).
pub trait TurnModelDeps {
    /// Explicit Settings default, or a derived default when none was configured.
    fn default_model_id(&self) -> Option<String>;
    /// Listed, enabled, available, and not a locked model.
    fn is_usable(&self, model_id: &str) -> bool;
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TurnModelError {
    NoDefaultModel,
    Unavailable(String),
}

impl fmt::Display for TurnModelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NoDefaultModel => f.write_str(NO_DEFAULT_MODEL_MESSAGE),
            Self::Unavailable(model_id) => write!(f, "Selected model is unavailable: {model_id}"),
        }
    }
}

impl std::error::Error for TurnModelError {}

/// `string | null | undefined` result of `resolveAgentTurnModel`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TurnModelChoice {
    /// `undefined`: legacy 1:1 session; the runtime restores its stored model.
    Restore,
    /// `null`: agent session without a choice; the runtime uses the app default.
    AppDefault,
    Model(String),
}

impl TurnModelChoice {
    /// JSON wire value (`None` when the TypeScript value is `undefined`).
    pub fn to_value(&self) -> Option<Value> {
        match self {
            Self::Restore => None,
            Self::AppDefault => Some(Value::Null),
            Self::Model(model_id) => Some(Value::String(model_id.clone())),
        }
    }
}

fn non_empty(candidate: Option<&str>) -> Option<&str> {
    candidate.filter(|value| !value.is_empty())
}

/// `resolveTurnModel`: `candidate` is the session's stored model (1:1) or the
/// agent's model (group); `None` stands for `null`/`undefined`.
pub fn resolve_turn_model(
    candidate: Option<&str>,
    deps: &dyn TurnModelDeps,
) -> Result<String, TurnModelError> {
    let selected = match non_empty(candidate) {
        Some(candidate) => Some(candidate.to_owned()),
        None => deps.default_model_id(),
    };
    let selected = selected
        .filter(|value| !value.is_empty())
        .ok_or(TurnModelError::NoDefaultModel)?;
    if !deps.is_usable(&selected) {
        return Err(TurnModelError::Unavailable(selected));
    }
    Ok(selected)
}

/// `resolveExplicitTurnModel`: a persisted selection, without applying defaults.
pub fn resolve_explicit_turn_model(
    candidate: Option<&str>,
    deps: &dyn TurnModelDeps,
) -> Result<Option<String>, TurnModelError> {
    match non_empty(candidate) {
        None => Ok(None),
        Some(candidate) => resolve_turn_model(Some(candidate), deps).map(Some),
    }
}

/// `resolveAgentTurnModel`: the session's saved choice, then the linked agent's
/// choice, before the app default.
pub fn resolve_agent_turn_model(
    agent_model_id: Option<&str>,
    session_model_id: Option<&str>,
    is_agent_session: bool,
    deps: &dyn TurnModelDeps,
) -> Result<TurnModelChoice, TurnModelError> {
    let persisted = non_empty(session_model_id).or(agent_model_id);
    Ok(match resolve_explicit_turn_model(persisted, deps)? {
        Some(model_id) => TurnModelChoice::Model(model_id),
        None if is_agent_session => TurnModelChoice::AppDefault,
        None => TurnModelChoice::Restore,
    })
}

/// `userTurnPromptInput`: zod-parsed `agent:prompt` payload -> runtime input.
/// Keys absent from `parsed` are `undefined` there.
pub fn user_turn_prompt_input(
    parsed: &Map<String, Value>,
    turn_model: &TurnModelChoice,
) -> Map<String, Value> {
    let mut input = Map::new();
    for key in ["sessionId", "message"] {
        if let Some(value) = parsed.get(key) {
            input.insert(key.to_owned(), value.clone());
        }
    }
    let context = parsed.get("context").filter(|value| !value.is_null());
    input.insert(
        "context".to_owned(),
        context.cloned().unwrap_or_else(|| Value::Array(Vec::new())),
    );
    for key in ["delivery", "userMessageId", "attachments", "skills", "mode"] {
        if let Some(value) = parsed.get(key) {
            input.insert(key.to_owned(), value.clone());
        }
    }
    if let Some(model) = turn_model.to_value() {
        input.insert("model".to_owned(), model);
    }
    if let Some(plan_id) = parsed.get("planId") {
        input.insert("planId".to_owned(), plan_id.clone());
    }
    input
}
