//! Pure conversation, avatar, run metrics, and session activity presentation contracts.

fn timeline_type(value: &serde_json::Value) -> &str {
    value
        .get("type")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
}

fn timeline_visual_tool(tool: &serde_json::Value) -> bool {
    // `visual_write` is currently the only catalog entry whose `render` capability is `visual`.
    tool.get("name").and_then(serde_json::Value::as_str) == Some("visual_write")
}

fn project_timeline_tool(
    tool: &serde_json::Value,
    transcript_blocks: &mut Vec<serde_json::Value>,
) -> serde_json::Value {
    if !timeline_visual_tool(tool) {
        return tool.clone();
    }
    if tool.get("isError").and_then(serde_json::Value::as_bool) != Some(true) {
        transcript_blocks.push(tool.clone());
    }
    let mut projected = tool.clone();
    if let Some(object) = projected.as_object_mut() {
        object.insert("summaryOnly".to_string(), serde_json::Value::Bool(true));
    }
    projected
}

/// Split the runtime timeline into the durable conversation and its execution record.
pub fn split_timeline_presentation(blocks: &[serde_json::Value]) -> serde_json::Value {
    let mut transcript_blocks = Vec::new();
    let mut activity_blocks = Vec::new();

    for block in blocks {
        match timeline_type(block) {
            "message" => {
                let is_user = block.get("role").and_then(serde_json::Value::as_str) == Some("user");
                let streaming =
                    block.get("streaming").and_then(serde_json::Value::as_bool) == Some(true);
                if is_user || !streaming {
                    transcript_blocks.push(block.clone());
                } else {
                    activity_blocks.push(block.clone());
                }
            }
            "work-fold" => {
                let mut activity_items = Vec::new();
                if let Some(items) = block.get("items").and_then(serde_json::Value::as_array) {
                    for item in items {
                        let item_type = timeline_type(item);
                        if item_type == "message"
                            && item.get("role").and_then(serde_json::Value::as_str) == Some("user")
                        {
                            transcript_blocks.push(item.clone());
                        } else if item_type == "tool" {
                            activity_items
                                .push(project_timeline_tool(item, &mut transcript_blocks));
                        } else if item_type == "work-activity-group" {
                            let mut group = item.clone();
                            if let Some(activities) =
                                item.get("items").and_then(serde_json::Value::as_array)
                            {
                                let projected: Vec<serde_json::Value> = activities
                                    .iter()
                                    .map(|activity| {
                                        if timeline_type(activity) == "tool" {
                                            project_timeline_tool(activity, &mut transcript_blocks)
                                        } else {
                                            activity.clone()
                                        }
                                    })
                                    .collect();
                                if let Some(object) = group.as_object_mut() {
                                    object.insert(
                                        "items".to_string(),
                                        serde_json::Value::Array(projected),
                                    );
                                }
                            }
                            activity_items.push(group);
                        } else {
                            activity_items.push(item.clone());
                        }
                    }
                }
                let mut projected_block = block.clone();
                if let Some(object) = projected_block.as_object_mut() {
                    object.insert(
                        "items".to_string(),
                        serde_json::Value::Array(activity_items),
                    );
                }
                activity_blocks.push(projected_block);
            }
            "tool" => activity_blocks.push(project_timeline_tool(block, &mut transcript_blocks)),
            _ => activity_blocks.push(block.clone()),
        }
    }

    serde_json::json!({
        "transcriptBlocks": transcript_blocks,
        "activityBlocks": activity_blocks,
    })
}
const AGENT_AVATAR_FACES_RS: [&str; 8] = [
    "happy", "curious", "sleepy", "wink", "focused", "cheeky", "calm", "bright",
];
const AGENT_AVATAR_COLORS_RS: [&str; 22] = [
    "red", "orange", "amber", "lime", "green", "teal", "sky", "blue", "violet", "pink", "rose",
    "fuchsia", "indigo", "cyan", "emerald", "yellow", "stone", "slate", "coral", "mint", "grape",
    "navy",
];
pub(crate) const AGENT_AVATAR_SHAPES_RS: [&str; 10] = [
    "circle",
    "squircle",
    "roundedSquare",
    "hexagon",
    "capsule",
    "blob",
    "diamond",
    "shield",
    "triangle",
    "pentagon",
];

/// Deterministic face, color and shape from an id using the renderer's UTF-16 FNV-1a.
pub fn agent_avatar_for_id(id: &str) -> serde_json::Value {
    let mut hash = 0x811c9dc5u32;
    for unit in id.encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(0x01000193);
    }
    let face_index = (hash as usize) % AGENT_AVATAR_FACES_RS.len();
    let color_index =
        ((hash as usize) / AGENT_AVATAR_FACES_RS.len()) % AGENT_AVATAR_COLORS_RS.len();
    let shape_index = ((hash as usize)
        / (AGENT_AVATAR_FACES_RS.len() * AGENT_AVATAR_COLORS_RS.len()))
        % AGENT_AVATAR_SHAPES_RS.len();
    serde_json::json!({
        "avatarFace": AGENT_AVATAR_FACES_RS[face_index],
        "avatarColor": AGENT_AVATAR_COLORS_RS[color_index],
        "avatarShape": AGENT_AVATAR_SHAPES_RS[shape_index],
    })
}

fn avatar_fill(color: &str) -> &'static str {
    match color {
        "red" => "#f87171",
        "orange" => "#fb923c",
        "amber" => "#fbbf24",
        "lime" => "#a3e635",
        "green" => "#4ade80",
        "teal" => "#2dd4bf",
        "sky" => "#38bdf8",
        "blue" => "#60a5fa",
        "violet" => "#a78bfa",
        "pink" => "#f472b6",
        "rose" => "#fb7185",
        "fuchsia" => "#e879f9",
        "indigo" => "#818cf8",
        "cyan" => "#22d3ee",
        "emerald" => "#34d399",
        "yellow" => "#facc15",
        "stone" => "#a8a29e",
        "slate" => "#475569",
        "coral" => "#ff7f6a",
        "mint" => "#6ee7b7",
        "grape" => "#7c3aed",
        "navy" => "#1e3a5f",
        _ => "#60a5fa",
    }
}

/// BoopFace head roundness (0 = square, 100 = round) for each persisted silhouette.
fn avatar_head_roundness(shape: &str) -> u32 {
    match shape {
        "circle" => 100,
        "blob" => 90,
        "capsule" => 80,
        "squircle" => 70,
        "pentagon" => 60,
        "roundedSquare" => 50,
        "shield" => 40,
        "hexagon" => 30,
        "diamond" => 20,
        "triangle" => 10,
        _ => 100,
    }
}

/// Eye color: light eyes on the dark fills, dark eyes on every other fill.
fn avatar_eye_color(color: &str, archived: bool) -> &'static str {
    if !archived && matches!(color, "slate" | "navy" | "grape") {
        "#f8f7f4"
    } else {
        "#1f1e1c"
    }
}

/// BoopFace presentation props after archived/animation state projection.
pub fn agent_avatar_presentation(
    color: &str,
    shape: &str,
    state: &str,
    animated: bool,
) -> serde_json::Value {
    let archived = state == "archived";
    serde_json::json!({
        "fill": if archived { "#71717a" } else { avatar_fill(color) },
        "eyeColor": avatar_eye_color(color, archived),
        "roundness": avatar_head_roundness(shape),
        "state": state,
        "paused": archived || !animated,
    })
}

/// How a persisted face is drawn with BoopFace: signature expression, eye cut,
/// idle gaze and idle time before dozing off (0: never).
pub fn agent_avatar_face_profile(face: &str) -> serde_json::Value {
    let (expression, eye_style, idle_gaze, auto_sleep_ms) = match face {
        "curious" => ("observe", "round", true, 0),
        "sleepy" => ("bored", "round", true, 15000),
        "wink" => ("wink", "round", true, 0),
        "focused" => ("inspect", "sharp", false, 0),
        "cheeky" => ("smug", "round", true, 0),
        "calm" => ("affirm", "round", false, 0),
        "bright" => ("bounce", "round", true, 0),
        _ => ("success", "round", true, 0),
    };
    serde_json::json!({
        "expression": expression,
        "eyeStyle": eye_style,
        "idleGaze": idle_gaze,
        "autoSleepMs": auto_sleep_ms,
    })
}

/// The face drawn for an avatar: a picker seed stands for its face, any other seed keeps the stored face.
pub fn agent_avatar_drawn_face<'a>(face: &'a str, seed: Option<&str>) -> &'a str {
    face_for_avatar_seed(seed).unwrap_or(face)
}

/// The avatar state of a member: archived wins, then room activity; queued displays idle.
pub fn agent_avatar_state(activity: Option<&str>, archived: bool) -> &'static str {
    if archived {
        return "archived";
    }
    if activity == Some("queued") {
        return "idle";
    }
    match activity {
        Some("waiting") => "waiting",
        Some("working") => "working",
        _ => "idle",
    }
}

fn json_nonnull_string<'a>(value: Option<&'a serde_json::Value>) -> Option<&'a str> {
    value
        .filter(|entry| !entry.is_null())
        .and_then(serde_json::Value::as_str)
}

/// A member's avatar: stored face/color/shape or the id-derived default, plus its draw seed.
pub fn member_avatar(member: &serde_json::Value) -> serde_json::Value {
    let agent_id = member
        .get("agentId")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let fallback = agent_avatar_for_id(agent_id);
    let seed = json_nonnull_string(member.get("avatarSeed"))
        .filter(|value| !value.is_empty())
        .unwrap_or(agent_id);
    let face = json_nonnull_string(member.get("avatarFace")).unwrap_or(
        fallback
            .get("avatarFace")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("happy"),
    );
    let color = json_nonnull_string(member.get("avatarColor")).unwrap_or(
        fallback
            .get("avatarColor")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("blue"),
    );
    let shape = json_nonnull_string(member.get("avatarShape")).unwrap_or(
        fallback
            .get("avatarShape")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("circle"),
    );
    serde_json::json!({
        "face": face,
        "color": color,
        "shape": shape,
        "seed": seed,
    })
}
fn finite_json_number(value: Option<&serde_json::Value>) -> Option<f64> {
    value
        .and_then(serde_json::Value::as_f64)
        .filter(|number| number.is_finite())
}

/// Only a fully numeric provider-reported token block counts; anything else is absent.
pub fn read_run_token_usage(value: &serde_json::Value) -> Option<serde_json::Value> {
    let object = value.as_object()?;
    const KEYS: [&str; 5] = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"];
    for key in KEYS {
        finite_json_number(object.get(key))?;
    }
    Some(serde_json::json!({
        "input": object.get("input").cloned().unwrap_or(serde_json::Value::Null),
        "output": object.get("output").cloned().unwrap_or(serde_json::Value::Null),
        "cacheRead": object.get("cacheRead").cloned().unwrap_or(serde_json::Value::Null),
        "cacheWrite": object.get("cacheWrite").cloned().unwrap_or(serde_json::Value::Null),
        "totalTokens": object.get("totalTokens").cloned().unwrap_or(serde_json::Value::Null),
    }))
}

/// Defensively read provider-reported model identity for a settled run.
pub fn read_run_response_model(value: &serde_json::Value) -> Option<serde_json::Value> {
    let object = value.as_object()?;
    let provider = object.get("provider")?.as_str()?;
    let model = object.get("model")?.as_str()?;
    let mut output = serde_json::json!({
        "provider": provider,
        "model": model,
    });
    if let Some(response_model) = object
        .get("responseModel")
        .and_then(serde_json::Value::as_str)
        .filter(|entry| !entry.is_empty())
    {
        output
            .as_object_mut()?
            .insert("responseModel".to_string(), response_model.into());
    }
    Some(output)
}

/// The provider-reported total — never a locally summed component estimate.
pub fn token_usage_total(usage: &serde_json::Value) -> Option<f64> {
    finite_json_number(usage.get("totalTokens"))
}

/// Usage is shown only when the reported total is positive.
pub fn has_positive_token_usage(usage: Option<&serde_json::Value>) -> bool {
    usage
        .and_then(token_usage_total)
        .is_some_and(|total| total > 0.0)
}

/// The footer renders while answer copy, usage, or model metadata exists.
pub fn has_turn_footer_content(
    answer: Option<&str>,
    usage: Option<&serde_json::Value>,
    model_label: Option<&str>,
) -> bool {
    answer.is_some_and(|value| !value.is_empty()) || usage.is_some() || model_label.is_some()
}

/// Effective model label for a turn, preferring provider `responseModel` then requested model.
pub fn resolve_run_model_label(
    models: Option<&[serde_json::Value]>,
    response_model: Option<&serde_json::Value>,
) -> Option<String> {
    let response_model = response_model?;
    let reported = response_model
        .get("responseModel")
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.is_empty());
    let requested = response_model
        .get("model")
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.is_empty());
    let effective_id = reported.or(requested)?;
    if let Some(catalog) = models.and_then(|entries| {
        entries
            .iter()
            .find(|model| model.get("id").and_then(serde_json::Value::as_str) == Some(effective_id))
    }) {
        if let Some(name) = catalog.get("name").and_then(serde_json::Value::as_str) {
            return Some(name.to_string());
        }
    }
    let provider = response_model
        .get("provider")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if provider.is_empty() {
        Some(effective_id.to_string())
    } else {
        Some(format!("{provider}/{effective_id}"))
    }
}

/// Elapsed run clock in the renderer's compact `Ns` / `Nm` / `Nm Ns` form.
pub fn format_elapsed(end: f64, start: f64) -> String {
    let seconds = ((end - start) / 1000.0).round().max(0.0) as u64;
    if seconds < 60 {
        return format!("{seconds}s");
    }
    let minutes = seconds / 60;
    let rest = seconds % 60;
    if rest == 0 {
        format!("{minutes}m")
    } else {
        format!("{minutes}m {rest}s")
    }
}

/// Turn duration from prompt send time when available, otherwise run start time.
pub fn format_run_duration(
    started_at: f64,
    user_message_created_at: Option<f64>,
    completed_at: Option<f64>,
) -> Option<serde_json::Value> {
    let completed_at = completed_at.filter(|value| value.is_finite())?;
    if let Some(prompt_at) = user_message_created_at.filter(|value| value.is_finite()) {
        return Some(serde_json::json!({
            "label": format_elapsed(completed_at, prompt_at),
            "fromPrompt": true,
        }));
    }
    Some(serde_json::json!({
        "label": format_elapsed(completed_at, started_at),
        "fromPrompt": false,
    }))
}

fn cmp_positive_f64_to_rational(
    value: f64,
    numerator: u64,
    denominator: u64,
) -> std::cmp::Ordering {
    let bits = value.to_bits();
    let exponent_bits = ((bits >> 52) & 0x7ff) as i32;
    let fraction = bits & ((1u64 << 52) - 1);
    let mantissa = if exponent_bits == 0 {
        fraction
    } else {
        (1u64 << 52) | fraction
    };
    let exponent = if exponent_bits == 0 {
        -1074
    } else {
        exponent_bits - 1075
    };
    let mut left = (mantissa as u128) * (denominator as u128);
    let mut right = numerator as u128;
    if exponent >= 0 {
        left <<= exponent as u32;
    } else {
        right <<= (-exponent) as u32;
    }
    left.cmp(&right)
}

/// JavaScript `Number.prototype.toFixed(1)` for non-negative finite input,
/// including its exact-decimal round-half-up tie behavior.
pub fn javascript_to_fixed_one_decimal(scaled: f64) -> String {
    let mut tenths = (scaled * 10.0).floor() as u64;
    while cmp_positive_f64_to_rational(scaled, tenths + 1, 10) != std::cmp::Ordering::Less {
        tenths += 1;
    }
    while tenths > 0 && cmp_positive_f64_to_rational(scaled, tenths, 10) == std::cmp::Ordering::Less
    {
        tenths -= 1;
    }
    let rounded =
        if cmp_positive_f64_to_rational(scaled, tenths * 2 + 1, 20) == std::cmp::Ordering::Less {
            tenths
        } else {
            tenths + 1
        };
    format!("{}.{}", rounded / 10, rounded % 10)
}

/// Compact token magnitude for timeline chrome.
pub fn format_token_count(value: f64) -> String {
    if !value.is_finite() || value < 0.0 {
        return String::new();
    }
    if value < 1000.0 {
        return format!("{}", value.round() as u64);
    }
    for (size, suffix) in [(1_000_000_000.0, "B"), (1_000_000.0, "M"), (1_000.0, "k")] {
        if value < size {
            continue;
        }
        let scaled = value / size;
        if scaled >= 100.0 {
            return format!("{}{}", scaled.round() as u64, suffix);
        }
        let text = javascript_to_fixed_one_decimal(scaled);
        let text = text.strip_suffix(".0").unwrap_or(&text);
        return format!("{text}{suffix}");
    }
    format!("{}", value.round() as u64)
}

fn trim_start_offset_js_whitespace(text: &str) -> usize {
    text.char_indices()
        .find(|(_, ch)| !ch.is_whitespace())
        .map_or(text.len(), |(index, _)| index)
}

fn is_js_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn subagent_definition_prefix_len(text: &str) -> Option<usize> {
    const OPEN: &str = "<subagent_definition";
    const CLOSE: &str = "</subagent_definition>";
    let start = trim_start_offset_js_whitespace(text);
    let after_open = text.get(start..)?.strip_prefix(OPEN)?;
    if after_open
        .as_bytes()
        .first()
        .is_some_and(|byte| is_js_word_byte(*byte))
    {
        return None;
    }
    let open_end_relative = after_open.find('>')?;
    let content_start = start + OPEN.len() + open_end_relative + 1;
    if let Some(close_relative) = text.get(content_start..)?.find(CLOSE) {
        Some(content_start + close_relative + CLOSE.len())
    } else {
        Some(text.len())
    }
}

fn extract_visible_subagent_task(rest: &str) -> Option<String> {
    const TASK_OPEN: &str = "<task>";
    const TASK_CLOSE: &str = "</task>";
    let start = trim_start_offset_js_whitespace(rest);
    let after_open = rest.get(start..)?.strip_prefix(TASK_OPEN)?;
    let mut search_from = 0;
    while let Some(relative_close) = after_open.get(search_from..)?.find(TASK_CLOSE) {
        let close_start = search_from + relative_close;
        let close_end = close_start + TASK_CLOSE.len();
        if after_open
            .get(close_end..)
            .is_some_and(|suffix| suffix.trim().is_empty())
        {
            return after_open
                .get(..close_start)
                .map(str::trim)
                .map(str::to_string);
        }
        search_from = close_end;
    }
    Some(after_open.trim().to_string())
}

/// Remove the internal subagent role wrapper and return only the user-visible task.
pub fn visible_subagent_prompt(text: &str) -> String {
    let Some(definition_end) = subagent_definition_prefix_len(text) else {
        return text.to_string();
    };
    let rest = &text[definition_end..];
    extract_visible_subagent_task(rest).unwrap_or_else(|| rest.trim().to_string())
}

/// Maximum accepted avatar seed length.
pub const AGENT_AVATAR_SEED_MAX: usize = 64;
/// Number of eye sets the picker seeds were hashed against (legacy `@tryopenbot/agent-avatar` 0.2.0).
pub const AVATAR_EYE_SET_COUNT: u32 = 27;

const AGENT_FACE_SEEDS_RS: [(&str, &str); 8] = [
    ("happy", "face-happy-9"),
    ("curious", "face-curious-14"),
    ("sleepy", "face-sleepy-2"),
    ("wink", "face-wink-29"),
    ("focused", "face-focused-18"),
    ("cheeky", "face-cheeky-15"),
    ("calm", "face-calm-40"),
    ("bright", "face-bright-46"),
];

/// The seed an agent avatar is drawn with: stored truthy seed, else id.
pub fn agent_avatar_seed(id: &str, avatar_seed: Option<&str>) -> String {
    avatar_seed
        .filter(|seed| !seed.is_empty())
        .unwrap_or(id)
        .to_string()
}

/// Eye-set index chosen by the avatar package's fnv1a + mix hash.
pub fn avatar_eye_index(seed: &str) -> u32 {
    let mut hash = 2166136261u32;
    for unit in format!("{seed}/eyes").encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(16777619);
    }
    let mut h = hash;
    h = (h ^ (h >> 16)).wrapping_mul(73244475);
    h = (h ^ (h >> 13)).wrapping_mul(3266489909);
    (h ^ (h >> 16)) % AVATAR_EYE_SET_COUNT
}

/// Deterministic copy seed for an injected random value in the JavaScript `[0, 1)` contract.
pub fn copy_avatar_seed(id: &str, avatar_seed: Option<&str>, random: f64) -> String {
    let source_eyes = avatar_eye_index(&agent_avatar_seed(id, avatar_seed));
    let options: Vec<&str> = AGENT_FACE_SEEDS_RS
        .iter()
        .map(|(_, seed)| *seed)
        .filter(|seed| avatar_eye_index(seed) != source_eyes)
        .collect();
    let pool: Vec<&str> = if options.is_empty() {
        AGENT_FACE_SEEDS_RS.iter().map(|(_, seed)| *seed).collect()
    } else {
        options
    };
    let index = ((random * pool.len() as f64).floor() as usize).min(pool.len() - 1);
    pool[index].to_string()
}

/// The face a picker seed stands for; none for custom/id-derived seeds.
pub fn face_for_avatar_seed(seed: Option<&str>) -> Option<&'static str> {
    let seed = seed.filter(|value| !value.is_empty())?;
    AGENT_FACE_SEEDS_RS
        .iter()
        .find(|(_, value)| *value == seed)
        .map(|(face, _)| *face)
}

/// Trimmed seed validation: absent/blank is null; bad charset or length is invalid.
pub fn normalize_avatar_seed(value: Option<&str>) -> Result<Option<String>, &'static str> {
    let seed = value.unwrap_or("").trim();
    if seed.is_empty() {
        return Ok(None);
    }
    let valid = seed.len() <= AGENT_AVATAR_SEED_MAX
        && seed
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
    if !valid {
        return Err("Invalid avatar seed.");
    }
    Ok(Some(seed.to_string()))
}

fn object_string_array(value: Option<&serde_json::Value>) -> Vec<String> {
    value
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(serde_json::Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn activity_bool(activity: &serde_json::Value, key: &str) -> bool {
    activity
        .get(key)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

fn activity_with_cursor(
    mut activity: serde_json::Value,
    event_cursor: Option<u64>,
) -> serde_json::Value {
    if let (Some(object), Some(cursor)) = (activity.as_object_mut(), event_cursor) {
        object.insert("eventCursor".to_string(), serde_json::json!(cursor));
    }
    activity
}

fn idle_session_activity() -> serde_json::Value {
    serde_json::json!({
        "running": false,
        "needsInput": false,
        "unread": false,
        "failed": false,
    })
}

fn reset_session_activity(running: bool, unread: bool, failed: bool) -> serde_json::Value {
    serde_json::json!({
        "running": running,
        "needsInput": false,
        "unread": unread,
        "failed": failed,
        "pendingInputRequestIds": [],
        "resolvedInputRequestIds": [],
    })
}

fn request_key_for_activity_event(event: &serde_json::Value) -> Option<String> {
    match event.get("type").and_then(serde_json::Value::as_str) {
        Some("permission.requested") => event
            .get("request")
            .and_then(|request| request.get("id"))
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("permission:{id}")),
        Some("question.requested") => event
            .get("request")
            .and_then(|request| request.get("id"))
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("question:{id}")),
        Some("permission.resolved") => event
            .get("requestId")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("permission:{id}")),
        Some("question.resolved") => event
            .get("requestId")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("question:{id}")),
        _ => None,
    }
}

/// Fold one event into the sidebar activity summary for a session.
pub fn reduce_session_activity(
    current: Option<&serde_json::Value>,
    event: &serde_json::Value,
    watched: bool,
) -> serde_json::Value {
    let activity = current.cloned().unwrap_or_else(idle_session_activity);
    let event_cursor = event
        .get("eventCursor")
        .and_then(serde_json::Value::as_u64)
        .filter(|cursor| *cursor <= (i64::MAX as u64));
    if let (Some(cursor), Some(existing)) = (
        event_cursor,
        activity
            .get("eventCursor")
            .and_then(serde_json::Value::as_u64),
    ) {
        if cursor <= existing {
            return activity;
        }
    }
    let event_type = event.get("type").and_then(serde_json::Value::as_str);
    match event_type {
        Some("run.started") => {
            activity_with_cursor(reset_session_activity(true, false, false), event_cursor)
        }
        Some("permission.requested") | Some("question.requested") => {
            let Some(request_key) = request_key_for_activity_event(event) else {
                return activity_with_cursor(activity, event_cursor);
            };
            let pending = object_string_array(activity.get("pendingInputRequestIds"));
            let resolved = object_string_array(activity.get("resolvedInputRequestIds"));
            if resolved.iter().any(|id| id == &request_key)
                || pending.iter().any(|id| id == &request_key)
            {
                return activity_with_cursor(activity, event_cursor);
            }
            let mut next = activity.clone();
            if let Some(object) = next.as_object_mut() {
                let mut pending = pending;
                pending.push(request_key);
                object.insert(
                    "pendingInputRequestIds".to_string(),
                    serde_json::json!(pending),
                );
                object.insert("needsInput".to_string(), serde_json::Value::Bool(true));
                object.insert(
                    "unread".to_string(),
                    serde_json::Value::Bool(if watched {
                        activity_bool(&activity, "unread")
                    } else {
                        true
                    }),
                );
            }
            activity_with_cursor(next, event_cursor)
        }
        Some("permission.resolved") | Some("question.resolved") => {
            let Some(request_key) = request_key_for_activity_event(event) else {
                return activity_with_cursor(activity, event_cursor);
            };
            let pending: Vec<String> = object_string_array(activity.get("pendingInputRequestIds"))
                .into_iter()
                .filter(|id| id != &request_key)
                .collect();
            let mut resolved: Vec<String> =
                object_string_array(activity.get("resolvedInputRequestIds"))
                    .into_iter()
                    .filter(|id| id != &request_key)
                    .collect();
            resolved.push(request_key);
            if resolved.len() > 64 {
                resolved = resolved.split_off(resolved.len() - 64);
            }
            let mut next = activity.clone();
            if let Some(object) = next.as_object_mut() {
                object.insert(
                    "pendingInputRequestIds".to_string(),
                    serde_json::json!(pending.clone()),
                );
                object.insert(
                    "resolvedInputRequestIds".to_string(),
                    serde_json::json!(resolved),
                );
                object.insert(
                    "needsInput".to_string(),
                    serde_json::Value::Bool(!pending.is_empty()),
                );
            }
            activity_with_cursor(next, event_cursor)
        }
        Some("run.completed") => {
            activity_with_cursor(reset_session_activity(false, !watched, false), event_cursor)
        }
        Some("run.failed") => {
            activity_with_cursor(reset_session_activity(false, !watched, true), event_cursor)
        }
        Some("run.cancelled") | Some("run.blocked") => {
            let mut next = activity.clone();
            if let Some(object) = next.as_object_mut() {
                object.insert("running".to_string(), serde_json::Value::Bool(false));
                object.insert("needsInput".to_string(), serde_json::Value::Bool(false));
                object.insert("pendingInputRequestIds".to_string(), serde_json::json!([]));
                object.insert("resolvedInputRequestIds".to_string(), serde_json::json!([]));
            }
            activity_with_cursor(next, event_cursor)
        }
        _ => activity_with_cursor(activity, event_cursor),
    }
}

/// Whether this event can change the sidebar activity summary.
pub fn affects_session_activity(event: &serde_json::Value) -> bool {
    matches!(
        event.get("type").and_then(serde_json::Value::as_str),
        Some(
            "run.started"
                | "run.completed"
                | "run.failed"
                | "run.cancelled"
                | "run.blocked"
                | "permission.requested"
                | "permission.resolved"
                | "question.requested"
                | "question.resolved"
        )
    )
}

/// Apply a durable activity snapshot unless live state is newer.
pub fn session_activity_from_snapshot(
    current: Option<&serde_json::Value>,
    snapshot: &serde_json::Value,
    session_status: &str,
) -> serde_json::Value {
    let snapshot_cursor = snapshot
        .get("eventCursor")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);
    if let Some(current) = current {
        let newer = match current
            .get("eventCursor")
            .and_then(serde_json::Value::as_u64)
        {
            None => true,
            Some(cursor) => cursor > snapshot_cursor,
        };
        if newer {
            return current.clone();
        }
    }
    serde_json::json!({
        "running": session_status == "running" || session_status == "starting",
        "needsInput": !object_string_array(snapshot.get("pendingInputRequestIds")).is_empty(),
        "unread": current.and_then(|activity| activity.get("unread")).and_then(serde_json::Value::as_bool).unwrap_or(false),
        "failed": session_status == "failed" || session_status == "error",
        "pendingInputRequestIds": object_string_array(snapshot.get("pendingInputRequestIds")),
        "resolvedInputRequestIds": [],
        "eventCursor": snapshot_cursor,
    })
}

/// Merge durable snapshots for many sessions into the renderer activity map.
pub fn merge_session_activity_snapshots(
    current: &serde_json::Value,
    sessions: &[serde_json::Value],
) -> serde_json::Value {
    let mut next = current.clone();
    for session in sessions {
        let Some(snapshot) = session
            .get("activitySnapshot")
            .filter(|value| !value.is_null())
        else {
            continue;
        };
        let Some(id) = session.get("id").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let status = session
            .get("status")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let existing = next.get(id);
        let activity = session_activity_from_snapshot(existing, snapshot, status);
        if existing != Some(&activity) {
            if let Some(object) = next.as_object_mut() {
                object.insert(id.to_string(), activity);
            }
        }
    }
    next
}
