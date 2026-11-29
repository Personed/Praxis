use std::sync::OnceLock;

use serde_json::{Map, Value, json};

use crate::AGENT_AVATAR_SHAPES_RS;

const GROUP_CAPABILITY_IDS: [&str; 6] =
    ["plan", "implement", "verify", "review", "research", "docs"];
const GROUP_SUPPORTED_TASK_KINDS: [&str; 7] = [
    "legacy", "code", "docs", "design", "review", "research", "question",
];
const CUSTOM_CAPABILITY_IDS: [&str; 2] = ["research", "docs"];
const CUSTOM_TASK_KINDS: [&str; 3] = ["docs", "research", "question"];

static AGENT_TEMPLATES_JSON: OnceLock<Value> = OnceLock::new();

pub fn group_capability_ids() -> Value {
    json!(GROUP_CAPABILITY_IDS)
}

pub fn group_supported_task_kinds() -> Value {
    json!(GROUP_SUPPORTED_TASK_KINDS)
}

fn string_array(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item.as_str().map(ToOwned::to_owned))
        .collect()
}

fn normalize_allowed(
    values: Option<&Value>,
    allowed: &[&str],
) -> Result<Vec<String>, &'static str> {
    let Some(values) = values else {
        return Ok(Vec::new());
    };
    let Some(items) = values.as_array() else {
        return Err("Invalid group member capabilities.");
    };
    if items
        .iter()
        .any(|item| item.as_str().is_none_or(|value| !allowed.contains(&value)))
    {
        return Err("Invalid group member capabilities.");
    }
    let present = string_array(values);
    Ok(allowed
        .iter()
        .filter(|value| present.iter().any(|item| item == *value))
        .map(|value| (*value).to_string())
        .collect())
}

fn capabilities_value(capability_ids: Vec<String>, supported_task_kinds: Vec<String>) -> Value {
    json!({
        "capabilityIds": capability_ids,
        "supportedTaskKinds": supported_task_kinds,
    })
}

pub fn normalize_group_member_capabilities(input: &Value) -> Result<Value, &'static str> {
    let capability_ids = normalize_allowed(input.get("capabilityIds"), &GROUP_CAPABILITY_IDS)?;
    let supported_task_kinds =
        normalize_allowed(input.get("supportedTaskKinds"), &GROUP_SUPPORTED_TASK_KINDS)?;
    Ok(capabilities_value(capability_ids, supported_task_kinds))
}

pub fn allocate_unique_group_avatar_shapes(members: &Value) -> Result<Value, String> {
    let members = members.as_array().cloned().unwrap_or_default();
    if members.len() > AGENT_AVATAR_SHAPES_RS.len() {
        return Err(format!(
            "A group can contain at most {} agents",
            AGENT_AVATAR_SHAPES_RS.len()
        ));
    }

    let mut used = Vec::<&str>::new();
    let mut preferred_owners = Vec::<&str>::new();
    let mut assignments = Vec::<(String, String)>::new();

    for member in &members {
        let Some(agent_id) = member.get("agentId").and_then(Value::as_str) else {
            continue;
        };
        let Some(shape) = member.get("preferredShape").and_then(Value::as_str) else {
            continue;
        };
        if preferred_owners.contains(&shape) {
            continue;
        }
        preferred_owners.push(shape);
        used.push(shape);
        assignments.retain(|(id, _)| id != agent_id);
        assignments.push((agent_id.to_string(), shape.to_string()));
    }

    for member in &members {
        let Some(agent_id) = member.get("agentId").and_then(Value::as_str) else {
            continue;
        };
        if assignments.iter().any(|(id, _)| id == agent_id) {
            continue;
        }
        let Some(shape) = AGENT_AVATAR_SHAPES_RS
            .iter()
            .find(|candidate| !used.contains(candidate))
        else {
            return Err(format!("No avatar shape remains for agent {agent_id}"));
        };
        used.push(shape);
        assignments.push((agent_id.to_string(), (*shape).to_string()));
    }

    let mut output = Vec::new();
    for member in &members {
        let Some(agent_id) = member.get("agentId").and_then(Value::as_str) else {
            continue;
        };
        let Some((_, shape)) = assignments.iter().find(|(id, _)| id == agent_id) else {
            return Err(format!("No avatar shape was assigned to agent {agent_id}"));
        };
        output.push(json!([agent_id, shape]));
    }
    Ok(Value::Array(output))
}

fn templates() -> &'static Value {
    AGENT_TEMPLATES_JSON.get_or_init(|| {
        serde_json::from_str(include_str!("catalogs/agent_templates.json"))
            .expect("embedded agent templates must be valid JSON")
    })
}

pub fn agent_templates() -> Value {
    templates().clone()
}

pub fn get_agent_template(template_id: &str) -> Option<Value> {
    templates()
        .as_array()?
        .iter()
        .find(|template| template.get("id").and_then(Value::as_str) == Some(template_id))
        .cloned()
}

pub fn agent_roles() -> Value {
    json!([
        {"id":"lead","label":"Lead","templateId":"planner"},
        {"id":"builder","label":"Builder","templateId":"builder"},
        {"id":"reviewer","label":"Reviewer","templateId":"reviewer"},
        {"id":"explorer","label":"Explorer","templateId":"explorer"},
        {"id":"librarian","label":"Librarian","templateId":"librarian"},
        {"id":"advisor","label":"Advisor","templateId":"oracle"},
        {"id":"designer","label":"Designer","templateId":"designer"},
        {"id":"custom","label":"Custom"},
    ])
}

pub fn custom_role_capabilities() -> Value {
    json!({
        "capabilityIds": CUSTOM_CAPABILITY_IDS,
        "supportedTaskKinds": CUSTOM_TASK_KINDS,
    })
}

pub fn get_agent_role(id: &str) -> Value {
    agent_roles()
        .as_array()
        .into_iter()
        .flatten()
        .find(|role| role.get("id").and_then(Value::as_str) == Some(id))
        .cloned()
        .unwrap_or_else(|| json!({"id":"custom","label":"Custom"}))
}

fn copy_capabilities(template: &Value) -> Value {
    capabilities_value(
        string_array(template.get("capabilityIds").unwrap_or(&Value::Null)),
        string_array(template.get("supportedTaskKinds").unwrap_or(&Value::Null)),
    )
}

pub fn capabilities_for_role(id: &str) -> Value {
    let role = get_agent_role(id);
    let template_id = role.get("templateId").and_then(Value::as_str).unwrap_or("");
    get_agent_template(template_id)
        .map(|template| copy_capabilities(&template))
        .unwrap_or_else(custom_role_capabilities)
}

fn role_key(text: &str) -> String {
    text.trim().to_lowercase()
}

pub fn role_id_for_label(label: Option<&str>) -> &'static str {
    let wanted = role_key(label.unwrap_or(""));
    if wanted.is_empty() {
        return "custom";
    }
    for role in agent_roles().as_array().into_iter().flatten() {
        let id = role.get("id").and_then(Value::as_str).unwrap_or("");
        if id == "custom" {
            continue;
        }
        let label_matches = role
            .get("label")
            .and_then(Value::as_str)
            .is_some_and(|label| role_key(label) == wanted);
        let template_matches = role
            .get("templateId")
            .and_then(Value::as_str)
            .and_then(get_agent_template)
            .and_then(|template| {
                template
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .is_some_and(|name| role_key(&name) == wanted);
        if label_matches || template_matches {
            return match id {
                "lead" => "lead",
                "builder" => "builder",
                "reviewer" => "reviewer",
                "explorer" => "explorer",
                "librarian" => "librarian",
                "advisor" => "advisor",
                "designer" => "designer",
                _ => "custom",
            };
        }
    }
    "custom"
}

fn role_id_for_template(template_id: Option<&str>) -> Option<&'static str> {
    let template_id = template_id?;
    agent_roles()
        .as_array()
        .into_iter()
        .flatten()
        .find(|role| role.get("templateId").and_then(Value::as_str) == Some(template_id))
        .and_then(|role| role.get("id").and_then(Value::as_str).map(str::to_owned))
        .map(|id| match id.as_str() {
            "lead" => "lead",
            "builder" => "builder",
            "reviewer" => "reviewer",
            "explorer" => "explorer",
            "librarian" => "librarian",
            "advisor" => "advisor",
            "designer" => "designer",
            _ => "custom",
        })
}

pub fn derived_role_id(agent: &Value) -> &'static str {
    role_id_for_template(agent.get("templateId").and_then(Value::as_str))
        .unwrap_or_else(|| role_id_for_label(agent.get("role").and_then(Value::as_str)))
}

pub fn effective_capabilities(agent: &Value) -> Value {
    let capability_ids = agent.get("capabilityIds").cloned().unwrap_or(Value::Null);
    let task_kinds = agent
        .get("supportedTaskKinds")
        .cloned()
        .unwrap_or(Value::Null);
    if capability_ids
        .as_array()
        .is_some_and(|items| !items.is_empty())
        && task_kinds.as_array().is_some_and(|items| !items.is_empty())
    {
        return capabilities_value(string_array(&capability_ids), string_array(&task_kinds));
    }
    capabilities_for_role(derived_role_id(agent))
}

fn same_string_members(left: &Value, right: &Value) -> bool {
    let left = string_array(left);
    let right = string_array(right);
    left.len() == right.len() && left.iter().all(|value| right.contains(value))
}

fn same_capabilities(left: &Value, right: &Value) -> bool {
    same_string_members(
        left.get("capabilityIds").unwrap_or(&Value::Null),
        right.get("capabilityIds").unwrap_or(&Value::Null),
    ) && same_string_members(
        left.get("supportedTaskKinds").unwrap_or(&Value::Null),
        right.get("supportedTaskKinds").unwrap_or(&Value::Null),
    )
}

pub fn has_custom_work_types(agent: &Value) -> bool {
    let saved = effective_capabilities(agent);
    let label_role =
        capabilities_for_role(role_id_for_label(agent.get("role").and_then(Value::as_str)));
    if same_capabilities(&saved, &label_role) {
        return false;
    }
    let Some(template_role) = role_id_for_template(agent.get("templateId").and_then(Value::as_str))
    else {
        return true;
    };
    !same_capabilities(&saved, &capabilities_for_role(template_role))
}

fn kind_word(kind: &str) -> Option<&'static str> {
    match kind {
        "code" => Some("code"),
        "docs" => Some("docs"),
        "design" => Some("design"),
        "review" => Some("review"),
        "research" => Some("research"),
        "question" => Some("question"),
        _ => None,
    }
}

fn capability_verb(id: &str) -> Option<&'static str> {
    match id {
        "plan" => Some("plans"),
        "implement" => Some("implements"),
        "verify" => Some("verifies"),
        "review" => Some("reviews"),
        "research" => Some("researches"),
        "docs" => Some("writes docs"),
        _ => None,
    }
}

fn plain_list(words: &[&str]) -> String {
    if words.len() <= 1 {
        return words.join("");
    }
    format!(
        "{} and {}",
        words[..words.len() - 1].join(", "),
        words[words.len() - 1]
    )
}

pub fn describe_capabilities(capabilities: &Value) -> String {
    let kinds = string_array(
        capabilities
            .get("supportedTaskKinds")
            .unwrap_or(&Value::Null),
    )
    .iter()
    .filter_map(|kind| kind_word(kind))
    .collect::<Vec<_>>();
    let verbs = string_array(capabilities.get("capabilityIds").unwrap_or(&Value::Null))
        .iter()
        .filter_map(|id| capability_verb(id))
        .collect::<Vec<_>>();
    let mut parts = Vec::new();
    if !kinds.is_empty() {
        parts.push(format!("Handles {} tasks.", plain_list(&kinds)));
    }
    if !verbs.is_empty() {
        let sentence = plain_list(&verbs);
        let mut chars = sentence.chars();
        let capitalized = chars
            .next()
            .map(|first| first.to_uppercase().collect::<String>() + chars.as_str())
            .unwrap_or_default();
        parts.push(format!("{capitalized}."));
    }
    if parts.is_empty() {
        "Handles untyped tasks only.".to_string()
    } else {
        parts.join(" ")
    }
}

pub fn agent_generation_defaults() -> Value {
    let mut output = Map::new();
    output.insert("generatedRoleMaxChars".to_string(), json!(40));
    output.insert("generatedInstructionsMaxChars".to_string(), json!(1500));
    output.insert("fallbackRole".to_string(), json!("Generalist"));
    output.insert(
        "fallbackInstructions".to_string(),
        json!("You are a generalist member of this group. Help with whatever the group needs: read the request, ask one short question when something important is unclear, then do the work.\n\nKeep changes small and safe, check your work (tests, a quick review of the diff), and report what you did, what you checked and what is left.\n\nLeave specialised work to the member whose role fits it better, and say so in the room."),
    );
    output.insert(
        "generationWarning".to_string(),
        json!("Couldn't generate — using a default. You can edit it."),
    );
    Value::Object(output)
}
