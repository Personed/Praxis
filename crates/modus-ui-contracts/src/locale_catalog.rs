//! Pure locale resolution and localized UI text catalog contracts.

pub fn resolve_group_room_locale(tag: Option<&str>) -> &'static str {
    let raw = tag.unwrap_or("").trim().to_lowercase().replace('_', "-");
    if raw.starts_with("pt") {
        "pt"
    } else if raw.starts_with("zh") {
        "zh"
    } else {
        "en"
    }
}

pub fn lookup_catalog_text(
    english: &serde_json::Value,
    localized: Option<&serde_json::Value>,
    key: &str,
) -> String {
    if let Some(value) = localized
        .and_then(|table| table.get(key))
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.is_empty())
    {
        return value.to_string();
    }
    english
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or(key)
        .to_string()
}

pub fn fill_catalog_text(template: &str, vars: Option<&serde_json::Value>) -> String {
    let Some(vars) = vars.and_then(serde_json::Value::as_object) else {
        return template.to_string();
    };
    regex::Regex::new(r"\{(\w+)\}")
        .expect("placeholder regex")
        .replace_all(template, |captures: &regex::Captures<'_>| {
            let whole = captures.get(0).expect("whole").as_str();
            let name = captures.get(1).expect("name").as_str();
            vars.get(name)
                .and_then(|value| {
                    value
                        .as_str()
                        .map(ToOwned::to_owned)
                        .or_else(|| value.as_f64().map(|v| v.to_string()))
                })
                .unwrap_or_else(|| whole.to_string())
        })
        .into_owned()
}

fn strip_one_at(name: &str) -> &str {
    name.strip_prefix('@').unwrap_or(name)
}

fn room_label(locale: &str, key: &str) -> &'static str {
    match (locale, key) {
        ("pt", "thinking") => "Pensando…",
        ("pt", "waitingOnModel") => "Aguardando o modelo…",
        ("pt", "exploring") => "Explorando…",
        ("pt", "reading") => "Lendo arquivos…",
        ("pt", "runningTests") => "Executando testes…",
        ("pt", "reviewing") => "Revisando…",
        ("pt", "writing") => "Escrevendo…",
        ("pt", "implementing") => "Implementando…",
        ("pt", "working") => "Trabalhando…",
        ("pt", "queued") => "Na fila…",
        ("pt", "waiting") => "Aguardando…",
        ("pt", "waitingForYou") => "Aguardando você…",
        ("pt", "stillWorking") => "Ainda trabalhando…",
        ("pt", "ready") => "Pronto para você",
        ("pt", "done") => "Concluído",
        ("pt", "failed") => "Falhou",
        ("pt", "stopped") => "Parado",
        ("zh", "thinking") => "思考中…",
        ("zh", "waitingOnModel") => "等待模型…",
        ("zh", "exploring") => "探索中…",
        ("zh", "reading") => "读取文件…",
        ("zh", "runningTests") => "运行测试…",
        ("zh", "reviewing") => "审查中…",
        ("zh", "writing") => "撰写中…",
        ("zh", "implementing") => "实现中…",
        ("zh", "working") => "工作中…",
        ("zh", "queued") => "排队中…",
        ("zh", "waiting") => "等待中…",
        ("zh", "waitingForYou") => "等待你…",
        ("zh", "stillWorking") => "仍在工作…",
        ("zh", "ready") => "等待你确认",
        ("zh", "done") => "完成",
        ("zh", "failed") => "失败",
        ("zh", "stopped") => "已停止",
        (_, "thinking") => "Thinking…",
        (_, "waitingOnModel") => "Waiting on model…",
        (_, "exploring") => "Exploring…",
        (_, "reading") => "Reading files…",
        (_, "runningTests") => "Running tests…",
        (_, "reviewing") => "Reviewing…",
        (_, "writing") => "Writing…",
        (_, "implementing") => "Implementing…",
        (_, "working") => "Working…",
        (_, "queued") => "Queued…",
        (_, "waiting") => "Waiting…",
        (_, "waitingForYou") => "Waiting for you…",
        (_, "stillWorking") => "Still working…",
        (_, "ready") => "Ready for you",
        (_, "done") => "Done",
        (_, "failed") => "Failed",
        (_, "stopped") => "Stopped",
        _ => "",
    }
}

pub fn group_room_label(key: &str, locale: Option<&str>) -> String {
    room_label(resolve_group_room_locale(locale), key).to_string()
}

pub fn group_waiting_for_agent_label(name: &str, locale: Option<&str>) -> String {
    let stripped = strip_one_at(name).trim();
    let clean = if stripped.is_empty() { "…" } else { stripped };
    match resolve_group_room_locale(locale) {
        "pt" => format!("Aguardando @{clean}…"),
        "zh" => format!("等待 @{clean}…"),
        _ => format!("Waiting for @{clean}…"),
    }
}

pub fn group_agent_working_label(names: &[String], locale: Option<&str>) -> String {
    let catalog = resolve_group_room_locale(locale);
    let cleaned: Vec<String> = names
        .iter()
        .map(|name| strip_one_at(name).trim().to_string())
        .filter(|name| !name.is_empty())
        .collect();
    if cleaned.is_empty() {
        return group_room_label("working", locale);
    }
    if cleaned.len() == 1 {
        return match catalog {
            "pt" => format!("{} está a trabalhar…", cleaned[0]),
            "zh" => format!("{} 工作中…", cleaned[0]),
            _ => format!("{} is working…", cleaned[0]),
        };
    }
    let last = cleaned.last().expect("nonempty names");
    let first = cleaned[..cleaned.len() - 1].join(", ");
    let list = match catalog {
        "zh" => cleaned.join("、"),
        "pt" => format!("{first} e {last}"),
        _ => format!("{first} and {last}"),
    };
    match catalog {
        "pt" => format!("{list} estão a trabalhar…"),
        "zh" => format!("{list} 工作中…"),
        _ => format!("{list} are working…"),
    }
}

pub fn thinking_state_key_from_live(input: &serde_json::Value) -> &'static str {
    if input
        .get("stillWorking")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
    {
        return "stillWorking";
    }
    let phase = input
        .get("phase")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let activity = input
        .get("activity")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_lowercase();
    let presence = input
        .get("presenceState")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_lowercase();
    if presence == "waiting_for_agent" || phase == "waiting" {
        return "waiting";
    }
    if presence == "blocked" || phase.contains("waiting for you") {
        return "waitingForYou";
    }
    if presence == "queued" || phase == "queued" {
        return "queued";
    }
    if regex::Regex::new(r"test|vitest|jest|pytest|spec")
        .expect("test regex")
        .is_match(&activity)
        || phase.contains("test")
    {
        return "runningTests";
    }
    if presence == "exploring" || phase.starts_with("explor") {
        return "exploring";
    }
    if presence == "reviewing" || phase.starts_with("review") {
        return "reviewing";
    }
    if presence == "running_tool" || phase.starts_with("implement") || phase == "working" {
        if regex::Regex::new(r"read|search|list|find|grep|glob")
            .expect("explore regex")
            .is_match(&activity)
        {
            return "exploring";
        }
        if activity.contains("read") {
            return "reading";
        }
        if regex::Regex::new(r"edit|writ|patch|bash|run|implement")
            .expect("implement regex")
            .is_match(&activity)
        {
            return "implementing";
        }
        return "working";
    }
    if presence == "writing" || phase.starts_with("writ") {
        return "writing";
    }
    if phase.starts_with("read")
        || regex::Regex::new(r"read|file")
            .expect("read regex")
            .is_match(&activity)
    {
        return "reading";
    }
    if phase == "done" {
        return "done";
    }
    if phase == "failed" {
        return "failed";
    }
    if phase == "stopped" {
        return "stopped";
    }
    "waitingOnModel"
}

pub fn group_status_label(key: &str, locale: Option<&str>) -> String {
    if matches!(key, "queued" | "waitingForYou" | "failed") {
        let label = group_room_label(key, locale);
        return label.strip_suffix('…').unwrap_or(&label).to_string();
    }
    match (resolve_group_room_locale(locale), key) {
        ("pt", "completed") => "Concluído",
        ("pt", "cancelled") => "Cancelado",
        ("pt", "interrupted") => "Interrompido",
        ("zh", "completed") => "已完成",
        ("zh", "cancelled") => "已取消",
        ("zh", "interrupted") => "已中断",
        (_, "completed") => "Completed",
        (_, "cancelled") => "Cancelled",
        (_, "interrupted") => "Interrupted",
        _ => key,
    }
    .to_string()
}

pub fn group_model_count_label(count: f64, locale: Option<&str>) -> String {
    let count = if count.fract() == 0.0 {
        (count as i64).to_string()
    } else {
        count.to_string()
    };
    match resolve_group_room_locale(locale) {
        "pt" => format!("{count} modelos"),
        "zh" => format!("{count} 个模型"),
        _ => format!("{count} models"),
    }
}

pub fn group_member_card_text(key: &str, locale: Option<&str>) -> String {
    match (resolve_group_room_locale(locale), key) {
        ("pt", "waitingForTurn") => "Aguardando a vez",
        ("pt", "workingOnTask") => "Trabalhando na tarefa",
        ("pt", "writingReply") => "Escrevendo uma resposta",
        ("pt", "retryTask") => "Tentar de novo",
        ("pt", "resumeTask") => "Retomar tarefa",
        ("pt", "sending") => "Enviando…",
        ("zh", "waitingForTurn") => "等待轮到它",
        ("zh", "workingOnTask") => "正在处理任务",
        ("zh", "writingReply") => "正在撰写回复",
        ("zh", "retryTask") => "重试任务",
        ("zh", "resumeTask") => "继续任务",
        ("zh", "sending") => "发送中…",
        (_, "waitingForTurn") => "Waiting for its turn",
        (_, "workingOnTask") => "Working on the task",
        (_, "writingReply") => "Writing a reply",
        (_, "retryTask") => "Retry task",
        (_, "resumeTask") => "Resume task",
        (_, "sending") => "Sending…",
        _ => key,
    }
    .to_string()
}

pub fn group_model_chip_text(key: &str, locale: Option<&str>) -> String {
    match (resolve_group_room_locale(locale), key) {
        ("pt", "model") => "Modelo",
        ("pt", "leadDefault") => "Lead responde por padrão",
        ("pt", "noLead") => "Sem Lead: a sala escolhe quem responde",
        ("pt", "defaultModel") => "Modelo padrão",
        ("pt", "coordinatorLead") => "Modo coordenador: o Lead responde",
        ("pt", "replyAuthor") => "A resposta vai para o autor da mensagem",
        ("pt", "archived") => "Arquivado",
        ("pt", "leadArchived") => "Lead arquivado",
        ("pt", "noTarget") => "Sem destinatário",
        ("pt", "nobody") => "Ninguém vai responder",
        ("pt", "archivedHint") => "Mencione um membro ativo ou desarquive o agente",
        ("pt", "leadArchivedHint") => "Mencione um membro ativo ou desarquive o Lead",
        ("pt", "noTargetHint") => "O autor não está mais na sala. Mencione um membro ativo",
        ("pt", "noLeadRequiredHint") => "Defina um Lead ou mencione um membro ativo",
        ("pt", "archivedSkipped") => "Arquivado, não será acordado",
        ("zh", "model") => "模型",
        ("zh", "leadDefault") => "默认由 Lead 回答",
        ("zh", "noLead") => "没有 Lead：由群组决定谁回答",
        ("zh", "defaultModel") => "默认模型",
        ("zh", "coordinatorLead") => "协调模式：由 Lead 回答",
        ("zh", "replyAuthor") => "回复将发给该消息的作者",
        ("zh", "archived") => "已归档",
        ("zh", "leadArchived") => "Lead 已归档",
        ("zh", "noTarget") => "没有接收者",
        ("zh", "nobody") => "没有人会回答",
        ("zh", "archivedHint") => "请提及一位活跃成员，或取消归档该智能体",
        ("zh", "leadArchivedHint") => "请提及一位活跃成员，或取消归档 Lead",
        ("zh", "noTargetHint") => "作者已不在群组中。请提及一位活跃成员",
        ("zh", "noLeadRequiredHint") => "请设置 Lead 或提及一位活跃成员",
        ("zh", "archivedSkipped") => "已归档，不会被唤醒",
        (_, "model") => "Model",
        (_, "leadDefault") => "Lead answers by default",
        (_, "noLead") => "No Lead: the room picks who answers",
        (_, "defaultModel") => "Default model",
        (_, "coordinatorLead") => "Coordinator mode: the Lead answers",
        (_, "replyAuthor") => "Reply goes to the message author",
        (_, "archived") => "Archived",
        (_, "leadArchived") => "Lead archived",
        (_, "noTarget") => "No recipient",
        (_, "nobody") => "Nobody will answer",
        (_, "archivedHint") => "Mention an active member or unarchive the agent",
        (_, "leadArchivedHint") => "Mention an active member or unarchive the Lead",
        (_, "noTargetHint") => "The author is no longer in the room. Mention an active member",
        (_, "noLeadRequiredHint") => "Set a Lead or mention an active member",
        (_, "archivedSkipped") => "Archived, will not be woken",
        _ => key,
    }
    .to_string()
}

pub fn add_to_chat_shortcut(platform: &str) -> &'static str {
    if regex::Regex::new(r"Mac|iPhone|iPad")
        .expect("platform regex")
        .is_match(platform)
    {
        "⌘L"
    } else {
        "Ctrl+L"
    }
}

pub fn normalize_excerpt_text(text: &str) -> String {
    regex::Regex::new(r"\s+")
        .expect("whitespace regex")
        .replace_all(text, " ")
        .trim()
        .to_string()
}

pub fn add_to_chat_widget_position(left: f64, top: f64, viewport_width: f64) -> serde_json::Value {
    serde_json::json!({
        "left": left.max(8.0).min(viewport_width - 140.0),
        "top": (top - 32.0).max(8.0),
    })
}

pub fn page_locator(page: Option<&str>) -> String {
    page.filter(|page| !page.is_empty())
        .map(|page| format!("p.{page}"))
        .unwrap_or_default()
}

fn manifest_string(manifest: &serde_json::Value, table: &str, key: &str) -> Option<String> {
    manifest
        .get(table)
        .and_then(|entries| entries.get(key))
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned)
}

pub fn material_icon_id_for_file(relative_path: &str, manifest: &serde_json::Value) -> String {
    let normalized = relative_path.replace('\\', "/").to_lowercase();
    let name = normalized.rsplit('/').next().unwrap_or(normalized.as_str());
    if let Some(by_name) = manifest_string(manifest, "fileNames", name)
        .or_else(|| manifest_string(manifest, "fileNames", &normalized))
    {
        if !by_name.is_empty() {
            return by_name;
        }
    }
    let parts: Vec<&str> = name.split('.').collect();
    for index in 1..parts.len() {
        let suffix = parts[index..].join(".");
        if let Some(by_extension) = manifest_string(manifest, "fileExtensions", &suffix) {
            if !by_extension.is_empty() {
                return by_extension;
            }
        }
    }
    manifest
        .get("file")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

pub fn material_icon_id_for_entry(
    kind: &str,
    name: &str,
    relative_path: &str,
    expanded: bool,
    manifest: &serde_json::Value,
) -> String {
    let lower_name = name.to_lowercase();
    if kind == "directory" {
        if expanded {
            return manifest_string(manifest, "folderNamesExpanded", &lower_name)
                .or_else(|| {
                    manifest
                        .get("folderExpanded")
                        .and_then(serde_json::Value::as_str)
                        .map(ToOwned::to_owned)
                })
                .unwrap_or_default();
        }
        return manifest_string(manifest, "folderNames", &lower_name)
            .or_else(|| {
                manifest
                    .get("folder")
                    .and_then(serde_json::Value::as_str)
                    .map(ToOwned::to_owned)
            })
            .unwrap_or_default();
    }
    material_icon_id_for_file(relative_path, manifest)
}

pub fn material_icon_file_name(id: &str, manifest: &serde_json::Value) -> String {
    manifest
        .get("iconDefinitions")
        .and_then(|definitions| definitions.get(id))
        .and_then(|definition| definition.get("iconPath"))
        .and_then(serde_json::Value::as_str)
        .and_then(|path| path.rsplit('/').next())
        .unwrap_or("")
        .to_string()
}

pub fn clip_fade_clipped(scroll_height: f64, client_height: f64) -> bool {
    scroll_height - client_height > 1.0
}

pub fn scroll_fade_edges(
    scroll_top: f64,
    scroll_height: f64,
    client_height: f64,
) -> serde_json::Value {
    serde_json::json!({
        "top": scroll_top > 1.0,
        "bottom": scroll_height - client_height - scroll_top > 1.0,
    })
}

pub fn ui_icon_size(name: &str) -> f64 {
    match name {
        "xs" => 12.0,
        "sm" => 14.0,
        "md" => 16.0,
        "lg" => 18.0,
        "rail" => 20.0,
        _ => 0.0,
    }
}

pub fn ui_icon_stroke(name: &str) -> f64 {
    match name {
        "xs" => 2.0,
        "sm" => 1.8,
        "md" => 1.7,
        "lg" => 1.6,
        "rail" => 1.65,
        _ => 0.0,
    }
}

pub fn utf8_byte_length_limited(value: &str, maximum: usize) -> Option<usize> {
    let units: Vec<u16> = value.encode_utf16().collect();
    if units.len() > maximum {
        return None;
    }
    let mut bytes = 0usize;
    let mut index = 0usize;
    while index < units.len() {
        let code = units[index] as u32;
        if code < 0x80 {
            bytes += 1;
        } else if code < 0x800 {
            bytes += 2;
        } else if (0xd800..=0xdbff).contains(&code) && index + 1 < units.len() {
            let next = units[index + 1] as u32;
            if (0xdc00..=0xdfff).contains(&next) {
                bytes += 4;
                index += 1;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
        if bytes > maximum {
            return None;
        }
        index += 1;
    }
    Some(bytes)
}

pub fn clean_source_url(raw: &str) -> String {
    let cleaned =
        raw.trim_end_matches(|ch| matches!(ch, ')' | ',' | '.' | ';' | '!' | '?' | ']' | '}'));
    let Ok(url) = url::Url::parse(cleaned) else {
        return String::new();
    };
    if (url.scheme() != "https" && url.scheme() != "http")
        || matches!(
            url.host_str().unwrap_or(""),
            "localhost" | "127.0.0.1" | "0.0.0.0" | "[::1]"
        )
    {
        return String::new();
    }
    url.to_string()
}

pub fn source_urls(value: &str) -> Result<Vec<String>, &'static str> {
    let pattern = regex::Regex::new(r#"(?i)https?://[^\s<>'"`]+"#).expect("url regex");
    let mut found = Vec::new();
    for (index, capture) in pattern.find_iter(value).enumerate() {
        if index + 1 > 64 {
            return Err("limit");
        }
        let url = clean_source_url(capture.as_str());
        if !url.is_empty() {
            found.push(url);
        }
    }
    Ok(found)
}

pub fn integration_name(tool_name: &str) -> String {
    let normalized = tool_name.to_lowercase();
    if normalized.contains("github") {
        return "GitHub".to_string();
    }
    if normalized.contains("composio") {
        return "Composio".to_string();
    }
    for known in [
        "dropbox", "drive", "gmail", "google", "linear", "notion", "outlook", "slack", "teams",
    ] {
        if normalized.contains(known) {
            let mut chars = known.chars();
            return chars
                .next()
                .map(|first| first.to_uppercase().collect::<String>() + chars.as_str())
                .unwrap_or_default();
        }
    }
    if normalized.starts_with("mcp__") {
        let provider = tool_name
            .split("__")
            .nth(1)
            .unwrap_or("")
            .replace(['-', '_'], " ")
            .trim()
            .to_string();
        if provider.is_empty() {
            return "MCP".to_string();
        }
        let mut output = String::new();
        let mut previous_word = false;
        for ch in provider.chars() {
            if ch.is_alphabetic() {
                if previous_word {
                    output.push(ch);
                } else {
                    output.extend(ch.to_uppercase());
                }
                previous_word = true;
            } else {
                output.push(ch);
                previous_word = ch.is_alphanumeric() || ch == '_';
            }
        }
        return output;
    }
    String::new()
}

pub fn is_external_source_tool(tool_name: &str) -> bool {
    let normalized = tool_name.to_lowercase();
    [
        "web",
        "search",
        "browser",
        "fetch",
        "http",
        "github",
        "composio",
        "mcp__",
        "notion",
        "linear",
        "slack",
        "drive",
        "dropbox",
        "gmail",
        "outlook",
        "teams",
        "documentation",
        "docs",
    ]
    .iter()
    .any(|part| normalized.contains(part))
}

pub fn is_file_read_tool(tool_name: &str) -> bool {
    regex::Regex::new(
        r"(?i)(?:^|[._:/-])(read|open|load|cat|grep|glob|list|view|search)(?:$|[._:/-])",
    )
    .expect("file read tool regex")
    .is_match(tool_name)
}

pub fn source_kind_for_url(href: &str) -> &'static str {
    let hostname = url::Url::parse(href)
        .ok()
        .and_then(|url| url.host_str().map(str::to_lowercase))
        .unwrap_or_default();
    if hostname == "github.com" || hostname.ends_with(".github.com") {
        return "github";
    }
    if hostname.starts_with("docs.")
        || hostname.starts_with("developer.")
        || hostname.starts_with("developers.")
        || hostname == "react.dev"
        || hostname == "nodejs.org"
        || hostname == "docs.rs"
        || hostname.contains("readthedocs")
        || hostname.contains("documentation")
    {
        return "documentation";
    }
    "url"
}

pub fn source_basename(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let normalized = normalized.strip_suffix('/').unwrap_or(&normalized);
    let base = normalized.rsplit('/').next().unwrap_or(normalized);
    if base.is_empty() {
        normalized.to_string()
    } else {
        base.to_string()
    }
}

pub fn run_source_key(source: &serde_json::Value) -> String {
    let kind = source
        .get("kind")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if let Some(href) = source
        .get("href")
        .and_then(serde_json::Value::as_str)
        .filter(|v| !v.is_empty())
    {
        return format!("{kind}:{href}");
    }
    if let Some(path) = source
        .get("path")
        .and_then(serde_json::Value::as_str)
        .filter(|v| !v.is_empty())
    {
        return format!("file:{path}");
    }
    format!(
        "{kind}:{}:{}",
        source
            .get("label")
            .and_then(serde_json::Value::as_str)
            .unwrap_or(""),
        source
            .get("detail")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
    )
}

const MAX_ACTIVE_TOOL_CALLS: usize = 256;
const MAX_ARGUMENT_SCAN_BYTES_PER_CALL: usize = 256 * 1024;
const MAX_ARGUMENT_SCAN_NODES_PER_CALL: usize = 16_384;
const MAX_ARGUMENT_SCAN_DEPTH: usize = 64;
const MAX_TOTAL_SOURCE_SCAN_BYTES: usize = 8 * 1024 * 1024;
const MAX_ACTIVE_ARGUMENT_REFERENCE_BYTES: usize = 256 * 1024;
const MAX_ACTIVE_CALL_METADATA_BYTES: usize = 256 * 1024;
const MAX_TOOL_IDENTITY_BYTES: usize = 4096;
const MAX_ACTIVE_TOOL_OUTPUT_BYTES: usize = 1024 * 1024;
const MAX_RETAINED_SOURCE_BYTES: usize = 256 * 1024;
const MAX_ARGUMENT_REFERENCES_PER_CALL: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunSourceError {
    Limit,
    Attribution,
}

impl RunSourceError {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Limit => "limit",
            Self::Attribution => "attribution",
        }
    }
}

fn utf8_len_within(value: &str, maximum: i64) -> Option<usize> {
    if maximum < 0 {
        return None;
    }
    utf8_byte_length_limited(value, maximum as usize)
}

struct ArgumentScan {
    paths: Vec<String>,
    urls: Vec<String>,
    scanned_bytes: usize,
    reference_bytes: usize,
    visited_nodes: usize,
}

impl ArgumentScan {
    fn add_scan_bytes(&mut self, bytes: usize) -> Result<(), RunSourceError> {
        self.scanned_bytes += bytes;
        if self.scanned_bytes > MAX_ARGUMENT_SCAN_BYTES_PER_CALL {
            return Err(RunSourceError::Limit);
        }
        Ok(())
    }

    fn add_reference(&mut self, value: String, urls: bool) -> Result<(), RunSourceError> {
        let bytes = utf8_byte_length_limited(&value, MAX_ACTIVE_ARGUMENT_REFERENCE_BYTES)
            .ok_or(RunSourceError::Limit)?;
        let target_len = if urls {
            self.urls.len()
        } else {
            self.paths.len()
        };
        if target_len >= MAX_ARGUMENT_REFERENCES_PER_CALL {
            return Err(RunSourceError::Limit);
        }
        self.reference_bytes += bytes;
        if self.reference_bytes > MAX_ACTIVE_ARGUMENT_REFERENCE_BYTES {
            return Err(RunSourceError::Limit);
        }
        if urls {
            self.urls.push(value);
        } else {
            self.paths.push(value);
        }
        Ok(())
    }
}

fn scan_argument_value(
    value: &serde_json::Value,
    key: &str,
    depth: usize,
    track_paths: bool,
    track_urls: bool,
    scan: &mut ArgumentScan,
) -> Result<(), RunSourceError> {
    scan.visited_nodes += 1;
    if scan.visited_nodes > MAX_ARGUMENT_SCAN_NODES_PER_CALL || depth > MAX_ARGUMENT_SCAN_DEPTH {
        return Err(RunSourceError::Limit);
    }
    scan.add_scan_bytes(8)?;

    match value {
        serde_json::Value::String(text) => {
            let remaining = MAX_ARGUMENT_SCAN_BYTES_PER_CALL as i64 - scan.scanned_bytes as i64;
            let bytes = utf8_len_within(text, remaining).ok_or(RunSourceError::Limit)?;
            scan.add_scan_bytes(bytes)?;
            if track_paths
                && regex::Regex::new(r"(?i)^(?:path|file|filepath|file_path|absolute_path|target)$")
                    .expect("path key regex")
                    .is_match(key)
            {
                let path = text.trim();
                if !path.is_empty()
                    && !regex::Regex::new(r"(?i)^(?:https?:|file:)")
                        .expect("path scheme regex")
                        .is_match(path)
                {
                    scan.add_reference(path.to_string(), false)?;
                }
            }
            if track_urls {
                for url in source_urls(text).map_err(|_| RunSourceError::Limit)? {
                    scan.add_reference(url, true)?;
                }
            }
        }
        serde_json::Value::Null | serde_json::Value::Bool(_) | serde_json::Value::Number(_) => {
            scan.add_scan_bytes(8)?;
        }
        serde_json::Value::Array(items) => {
            if items.len() > MAX_ARGUMENT_SCAN_NODES_PER_CALL - scan.visited_nodes {
                return Err(RunSourceError::Limit);
            }
            for item in items {
                scan_argument_value(item, key, depth + 1, track_paths, track_urls, scan)?;
            }
        }
        serde_json::Value::Object(map) => {
            for (child_key, child) in map {
                let remaining = MAX_ARGUMENT_SCAN_BYTES_PER_CALL as i64 - scan.scanned_bytes as i64;
                let key_bytes =
                    utf8_len_within(child_key, remaining).ok_or(RunSourceError::Limit)?;
                scan.add_scan_bytes(key_bytes)?;
                scan_argument_value(child, child_key, depth + 1, track_paths, track_urls, scan)?;
            }
        }
    }
    Ok(())
}

pub fn collect_argument_references(
    args: &serde_json::Value,
    track_paths: bool,
    track_urls: bool,
) -> Result<serde_json::Value, RunSourceError> {
    let mut scan = ArgumentScan {
        paths: Vec::new(),
        urls: Vec::new(),
        scanned_bytes: 0,
        reference_bytes: 0,
        visited_nodes: 0,
    };
    scan_argument_value(args, "", 0, track_paths, track_urls, &mut scan)?;
    Ok(serde_json::json!({
        "paths": scan.paths,
        "urls": scan.urls,
        "scannedBytes": scan.scanned_bytes,
        "referenceBytes": scan.reference_bytes,
    }))
}

#[derive(Clone)]
struct SourceToolCall {
    run_id: Option<String>,
    tool_name: String,
    paths: Vec<String>,
    urls: Vec<String>,
    output: String,
    tracks_output: bool,
    completed_successfully: bool,
    retained_metadata_bytes: usize,
    retained_reference_bytes: usize,
    retained_output_bytes: usize,
}

pub struct RunSourceCollector {
    target_run_id: String,
    calls: std::collections::HashMap<String, SourceToolCall>,
    active_call_run_ids: std::collections::HashMap<String, Option<String>>,
    sources: Vec<(String, serde_json::Value)>,
    source_keys: std::collections::HashSet<String>,
    active_run_id: Option<String>,
    failure: Option<RunSourceError>,
    scanned_bytes: usize,
    active_metadata_bytes: usize,
    active_reference_bytes: usize,
    active_output_bytes: usize,
    retained_source_bytes: usize,
}

impl RunSourceCollector {
    pub fn new(target_run_id: &str) -> Result<Self, RunSourceError> {
        if utf8_byte_length_limited(target_run_id, MAX_TOOL_IDENTITY_BYTES).is_none() {
            return Err(RunSourceError::Limit);
        }
        Ok(Self {
            target_run_id: target_run_id.to_string(),
            calls: std::collections::HashMap::new(),
            active_call_run_ids: std::collections::HashMap::new(),
            sources: Vec::new(),
            source_keys: std::collections::HashSet::new(),
            active_run_id: None,
            failure: None,
            scanned_bytes: 0,
            active_metadata_bytes: 0,
            active_reference_bytes: 0,
            active_output_bytes: 0,
            retained_source_bytes: 0,
        })
    }

    fn assert_run_scan_budget(&mut self, bytes: usize) -> Result<(), RunSourceError> {
        self.scanned_bytes += bytes;
        if self.scanned_bytes > MAX_TOTAL_SOURCE_SCAN_BYTES {
            return Err(RunSourceError::Limit);
        }
        Ok(())
    }

    fn release_call(&mut self, tool_call_id: &str) {
        if let Some(call) = self.calls.remove(tool_call_id) {
            self.active_metadata_bytes = self
                .active_metadata_bytes
                .saturating_sub(call.retained_metadata_bytes);
            self.active_reference_bytes = self
                .active_reference_bytes
                .saturating_sub(call.retained_reference_bytes);
            self.active_output_bytes = self
                .active_output_bytes
                .saturating_sub(call.retained_output_bytes);
        }
        self.active_call_run_ids.remove(tool_call_id);
    }

    fn add_source(&mut self, source: serde_json::Value) -> Result<(), RunSourceError> {
        let mut source_bytes = 0usize;
        for key in ["kind", "label", "href", "path", "detail"] {
            let value = source
                .get(key)
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let remaining = MAX_RETAINED_SOURCE_BYTES as i64 - source_bytes as i64;
            let bytes = utf8_len_within(value, remaining).ok_or(RunSourceError::Limit)?;
            source_bytes += bytes;
        }
        let key = run_source_key(&source);
        if self.source_keys.contains(&key) || self.sources.len() >= 24 {
            return Ok(());
        }
        let remaining = MAX_RETAINED_SOURCE_BYTES as i64 - source_bytes as i64;
        let key_bytes = utf8_len_within(&key, remaining).ok_or(RunSourceError::Limit)?;
        let retained_bytes = source_bytes + key_bytes + 32;
        if self.retained_source_bytes + retained_bytes > MAX_RETAINED_SOURCE_BYTES {
            return Err(RunSourceError::Limit);
        }
        let mut stored = source;
        if let Some(object) = stored.as_object_mut() {
            object.insert("id".to_string(), serde_json::Value::String(key.clone()));
        }
        self.source_keys.insert(key.clone());
        self.sources.push((key, stored));
        self.retained_source_bytes += retained_bytes;
        Ok(())
    }

    fn add_completed_call_sources(&mut self, call: &SourceToolCall) -> Result<(), RunSourceError> {
        if call.run_id.as_deref() != Some(self.target_run_id.as_str())
            || !call.completed_successfully
        {
            return Ok(());
        }
        let integration = integration_name(&call.tool_name);
        if !integration.is_empty() {
            let action = regex::Regex::new(r"(?i)^mcp__[^_]+__")
                .expect("mcp action prefix regex")
                .replace(&call.tool_name, "")
                .to_string();
            let action = regex::Regex::new(r"(?i)^(?:composio[_:.-]?)")
                .expect("composio action prefix regex")
                .replace(&action, "")
                .to_string();
            let action = regex::Regex::new(r"[._-]+")
                .expect("action separator regex")
                .replace_all(&action, " ")
                .trim()
                .to_string();
            let mut source = serde_json::json!({
                "id": "",
                "kind": if integration == "GitHub" { "github" } else { "connection" },
                "label": integration,
            });
            if !action.is_empty() {
                source["detail"] = serde_json::Value::String(action);
            }
            self.add_source(source)?;
        }

        if is_file_read_tool(&call.tool_name) {
            for path in &call.paths {
                self.add_source(serde_json::json!({
                    "id": "",
                    "kind": "file",
                    "label": source_basename(path),
                    "path": path,
                }))?;
            }
        }

        if is_external_source_tool(&call.tool_name) {
            let mut urls = source_urls(&call.output).map_err(|_| RunSourceError::Limit)?;
            urls.extend(call.urls.iter().cloned());
            for href in urls {
                let hostname = url::Url::parse(&href)
                    .ok()
                    .and_then(|parsed| parsed.host_str().map(str::to_lowercase))
                    .unwrap_or_default();
                self.add_source(serde_json::json!({
                    "id": "",
                    "kind": source_kind_for_url(&href),
                    "label": hostname,
                    "href": href,
                }))?;
            }
        }
        Ok(())
    }

    pub fn append(&mut self, items: &[serde_json::Value]) -> Result<(), RunSourceError> {
        if let Some(error) = self.failure {
            return Err(error);
        }
        let result = self.append_inner(items);
        if let Err(error) = result {
            self.failure = Some(error);
        }
        result
    }

    fn append_inner(&mut self, items: &[serde_json::Value]) -> Result<(), RunSourceError> {
        for item in items {
            let event = item.get("event").unwrap_or(item);
            let event_type = event
                .get("type")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            match event_type {
                "run.started" => {
                    let run_id = event
                        .get("runId")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    if utf8_byte_length_limited(run_id, MAX_TOOL_IDENTITY_BYTES).is_none() {
                        return Err(RunSourceError::Limit);
                    }
                    self.active_run_id = Some(run_id.to_string());
                }
                "run.completed" | "run.failed" | "run.blocked" | "run.cancelled" => {
                    let run_id = event
                        .get("runId")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    if self.active_run_id.as_deref() == Some(run_id) {
                        self.active_run_id = None;
                    }
                    let release: Vec<String> = self
                        .active_call_run_ids
                        .iter()
                        .filter(|(_, active)| active.as_deref() == Some(run_id))
                        .map(|(id, _)| id.clone())
                        .collect();
                    for tool_call_id in release {
                        self.release_call(&tool_call_id);
                    }
                }
                "tool.started" => {
                    let tool_call_id = event
                        .get("toolCallId")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    let explicit_run_id = event.get("runId").and_then(serde_json::Value::as_str);
                    let run_id = explicit_run_id
                        .map(ToOwned::to_owned)
                        .or_else(|| self.active_run_id.clone());
                    let tool_call_id_bytes =
                        utf8_byte_length_limited(tool_call_id, MAX_TOOL_IDENTITY_BYTES)
                            .ok_or(RunSourceError::Limit)?;
                    let run_id_bytes = run_id
                        .as_deref()
                        .map(|value| {
                            utf8_byte_length_limited(value, MAX_TOOL_IDENTITY_BYTES)
                                .ok_or(RunSourceError::Limit)
                        })
                        .transpose()?
                        .unwrap_or(0);
                    if self.active_call_run_ids.contains_key(tool_call_id) {
                        return Err(RunSourceError::Attribution);
                    }
                    if self.active_call_run_ids.len() >= MAX_ACTIVE_TOOL_CALLS {
                        return Err(RunSourceError::Limit);
                    }
                    self.active_call_run_ids
                        .insert(tool_call_id.to_string(), run_id.clone());
                    if run_id.as_deref() != Some(self.target_run_id.as_str()) {
                        continue;
                    }

                    let tool_name = event
                        .get("toolName")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    let tool_name_bytes =
                        utf8_byte_length_limited(tool_name, MAX_TOOL_IDENTITY_BYTES)
                            .ok_or(RunSourceError::Limit)?;
                    let retained_metadata_bytes =
                        tool_call_id_bytes + tool_name_bytes + run_id_bytes;
                    if self.active_metadata_bytes + retained_metadata_bytes
                        > MAX_ACTIVE_CALL_METADATA_BYTES
                    {
                        return Err(RunSourceError::Limit);
                    }

                    let tracks_paths = is_file_read_tool(tool_name);
                    let tracks_urls = is_external_source_tool(tool_name);
                    let references = if (tracks_paths || tracks_urls) && event.get("args").is_some()
                    {
                        collect_argument_references(
                            event.get("args").expect("checked"),
                            tracks_paths,
                            tracks_urls,
                        )?
                    } else {
                        serde_json::json!({"paths": [], "urls": [], "scannedBytes": 0, "referenceBytes": 0})
                    };
                    let scanned = references["scannedBytes"].as_u64().unwrap_or(0) as usize;
                    let reference_bytes =
                        references["referenceBytes"].as_u64().unwrap_or(0) as usize;
                    self.assert_run_scan_budget(scanned)?;
                    if self.active_reference_bytes + reference_bytes
                        > MAX_ACTIVE_ARGUMENT_REFERENCE_BYTES
                    {
                        return Err(RunSourceError::Limit);
                    }
                    self.active_metadata_bytes += retained_metadata_bytes;
                    self.active_reference_bytes += reference_bytes;
                    self.calls.insert(
                        tool_call_id.to_string(),
                        SourceToolCall {
                            run_id,
                            tool_name: tool_name.to_string(),
                            paths: references["paths"]
                                .as_array()
                                .cloned()
                                .unwrap_or_default()
                                .into_iter()
                                .filter_map(|v| v.as_str().map(str::to_string))
                                .collect(),
                            urls: references["urls"]
                                .as_array()
                                .cloned()
                                .unwrap_or_default()
                                .into_iter()
                                .filter_map(|v| v.as_str().map(str::to_string))
                                .collect(),
                            output: String::new(),
                            tracks_output: tracks_urls,
                            completed_successfully: false,
                            retained_metadata_bytes,
                            retained_reference_bytes: reference_bytes,
                            retained_output_bytes: 0,
                        },
                    );
                }
                "tool.output" => {
                    let tool_call_id = event
                        .get("toolCallId")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    if utf8_byte_length_limited(tool_call_id, MAX_TOOL_IDENTITY_BYTES).is_none() {
                        return Err(RunSourceError::Limit);
                    }
                    if !matches!(
                        self.active_call_run_ids.get(tool_call_id),
                        Some(Some(run_id)) if run_id == &self.target_run_id
                    ) {
                        continue;
                    }
                    if !self
                        .calls
                        .get(tool_call_id)
                        .map(|call| call.tracks_output)
                        .unwrap_or(false)
                    {
                        continue;
                    }
                    let output = event
                        .get("output")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    let remaining =
                        MAX_ACTIVE_TOOL_OUTPUT_BYTES as i64 - self.active_output_bytes as i64;
                    let bytes = utf8_len_within(output, remaining).ok_or(RunSourceError::Limit)?;
                    self.assert_run_scan_budget(bytes)?;
                    self.active_output_bytes += bytes;
                    let call = self.calls.get_mut(tool_call_id).expect("active call");
                    call.retained_output_bytes += bytes;
                    call.output.push_str(output);
                }
                "tool.ended" => {
                    let tool_call_id = event
                        .get("toolCallId")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    if utf8_byte_length_limited(tool_call_id, MAX_TOOL_IDENTITY_BYTES).is_none() {
                        return Err(RunSourceError::Limit);
                    }
                    let Some(started_run_id) = self.active_call_run_ids.get(tool_call_id).cloned()
                    else {
                        continue;
                    };
                    let event_run_id = event.get("runId").and_then(serde_json::Value::as_str);
                    if event_run_id.is_some() && event_run_id != started_run_id.as_deref() {
                        return Err(RunSourceError::Attribution);
                    }
                    if started_run_id.as_deref() != Some(self.target_run_id.as_str()) {
                        self.active_call_run_ids.remove(tool_call_id);
                        continue;
                    }
                    if !self.calls.contains_key(tool_call_id) {
                        self.active_call_run_ids.remove(tool_call_id);
                        continue;
                    }
                    let (previous_tool_name, previous_run_id, next_tool_name) = {
                        let call = self.calls.get(tool_call_id).expect("checked");
                        (
                            call.tool_name.clone(),
                            call.run_id.clone(),
                            event
                                .get("toolName")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or(&call.tool_name)
                                .to_string(),
                        )
                    };
                    let previous_tool_name_bytes =
                        utf8_byte_length_limited(&previous_tool_name, MAX_TOOL_IDENTITY_BYTES)
                            .ok_or(RunSourceError::Limit)?;
                    let next_tool_name_bytes =
                        utf8_byte_length_limited(&next_tool_name, MAX_TOOL_IDENTITY_BYTES)
                            .ok_or(RunSourceError::Limit)?;
                    let previous_run_id_bytes = previous_run_id
                        .as_deref()
                        .map(|value| {
                            utf8_byte_length_limited(value, MAX_TOOL_IDENTITY_BYTES)
                                .ok_or(RunSourceError::Limit)
                        })
                        .transpose()?
                        .unwrap_or(0);
                    let next_run_id_bytes = started_run_id
                        .as_deref()
                        .map(|value| {
                            utf8_byte_length_limited(value, MAX_TOOL_IDENTITY_BYTES)
                                .ok_or(RunSourceError::Limit)
                        })
                        .transpose()?
                        .unwrap_or(0);
                    let metadata_delta = next_tool_name_bytes as i64
                        - previous_tool_name_bytes as i64
                        + next_run_id_bytes as i64
                        - previous_run_id_bytes as i64;
                    if self.active_metadata_bytes as i64 + metadata_delta
                        > MAX_ACTIVE_CALL_METADATA_BYTES as i64
                    {
                        return Err(RunSourceError::Limit);
                    }
                    self.active_metadata_bytes =
                        (self.active_metadata_bytes as i64 + metadata_delta) as usize;
                    {
                        let call = self.calls.get_mut(tool_call_id).expect("checked");
                        call.retained_metadata_bytes =
                            (call.retained_metadata_bytes as i64 + metadata_delta) as usize;
                        call.run_id = started_run_id.clone();
                        call.tool_name = next_tool_name;
                        call.completed_successfully = !event
                            .get("isError")
                            .and_then(serde_json::Value::as_bool)
                            .unwrap_or(false)
                            && !event
                                .get("aborted")
                                .and_then(serde_json::Value::as_bool)
                                .unwrap_or(false)
                            && !event
                                .get("skipped")
                                .and_then(serde_json::Value::as_bool)
                                .unwrap_or(false);
                    }
                    let call = self.calls.get(tool_call_id).expect("checked").clone();
                    let add_result = self.add_completed_call_sources(&call);
                    self.release_call(tool_call_id);
                    add_result?;
                }
                _ => {}
            }
        }
        Ok(())
    }

    pub fn finish(&self) -> Result<Vec<serde_json::Value>, RunSourceError> {
        if let Some(error) = self.failure {
            return Err(error);
        }
        Ok(self
            .sources
            .iter()
            .map(|(_, source)| source.clone())
            .collect())
    }
}

pub fn collect_run_sources(
    items: &[serde_json::Value],
    target_run_id: &str,
) -> Result<Vec<serde_json::Value>, RunSourceError> {
    let mut collector = RunSourceCollector::new(target_run_id)?;
    collector.append(items)?;
    collector.finish()
}

pub fn split_command_line(line: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut has_token = false;
    for ch in line.chars() {
        if let Some(active_quote) = quote {
            if ch == active_quote {
                quote = None;
            } else {
                current.push(ch);
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            has_token = true;
            continue;
        }
        if ch.is_whitespace() {
            if has_token {
                parts.push(std::mem::take(&mut current));
                has_token = false;
            }
            continue;
        }
        current.push(ch);
        has_token = true;
    }
    if has_token {
        parts.push(current);
    }
    parts
}

pub fn join_command_line(parts: &[String]) -> String {
    let literal_double_quote = "\"'\"'\"";
    parts
        .iter()
        .map(|part| {
            if part.is_empty() {
                return "\"\"".to_string();
            }
            if part
                .chars()
                .any(|ch| ch.is_whitespace() || ch == '"' || ch == '\'')
            {
                format!("\"{}\"", part.replace('"', literal_double_quote))
            } else {
                part.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn windows_build(system_version: &str) -> Option<f64> {
    let captures = regex::Regex::new(r"^(\d+)\.(\d+)\.(\d+)")
        .expect("windows version regex")
        .captures(system_version.trim())?;
    let major = captures.get(1)?.as_str().parse::<f64>().ok()?;
    let minor = captures.get(2)?.as_str().parse::<f64>().ok()?;
    let build = captures.get(3)?.as_str().parse::<f64>().ok()?;
    if !(major.fract() == 0.0 && minor.fract() == 0.0 && build.fract() == 0.0) {
        return None;
    }
    if major > 10.0 {
        return Some(9_007_199_254_740_991.0);
    }
    if major != 10.0 || minor != 0.0 {
        return None;
    }
    Some(build)
}

pub fn resolve_window_appearance(platform: &str, system_version: &str) -> serde_json::Value {
    if platform == "darwin" {
        return serde_json::json!({"chrome":"macos","glass":"native"});
    }
    if platform == "win32" {
        return serde_json::json!({
            "chrome":"windows-overlay",
            "glass": if windows_build(system_version).unwrap_or(0.0) >= 22_621.0 { "native" } else { "solid" },
        });
    }
    serde_json::json!({"chrome":"system","glass":"solid"})
}

pub fn theme_source_for(theme: &str) -> &'static str {
    match theme {
        "system" => "system",
        "light" => "light",
        _ => "dark",
    }
}

pub fn appearance_effective_theme(theme: &str, os_dark: bool) -> &'static str {
    if theme == "system" {
        return if os_dark { "dark" } else { "light" };
    }
    if theme == "light" { "light" } else { "dark" }
}

pub fn effective_transparency(preferences: &serde_json::Value) -> String {
    let transparency = preferences
        .get("transparency")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("sidebar");
    let chosen = preferences
        .get("transparencyChosen")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
        || transparency != "sidebar";
    if chosen {
        transparency.to_string()
    } else {
        "full".to_string()
    }
}

pub fn apply_appearance_input(
    preferences: &serde_json::Value,
    input: &serde_json::Value,
) -> serde_json::Value {
    let chosen = preferences
        .get("transparencyChosen")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
        || input.get("transparency").is_some();
    let theme = input
        .get("theme")
        .and_then(serde_json::Value::as_str)
        .or_else(|| preferences.get("theme").and_then(serde_json::Value::as_str))
        .unwrap_or("dark");
    let transparency = input
        .get("transparency")
        .and_then(serde_json::Value::as_str)
        .or_else(|| {
            preferences
                .get("transparency")
                .and_then(serde_json::Value::as_str)
        })
        .unwrap_or("sidebar");
    let mut output = serde_json::json!({
        "theme": theme,
        "transparency": transparency,
        "look": "new",
    });
    if chosen {
        output["transparencyChosen"] = serde_json::Value::Bool(true);
    }
    output
}

pub fn resolve_appearance(
    window: &serde_json::Value,
    preferences: &serde_json::Value,
    os: &serde_json::Value,
) -> serde_json::Value {
    let theme = preferences
        .get("theme")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("dark");
    let transparency = effective_transparency(preferences);
    let os_dark = os
        .get("dark")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let effective_theme = appearance_effective_theme(theme, os_dark);
    let supported = window.get("glass").and_then(serde_json::Value::as_str) == Some("native");
    let blocked_by: Option<&str> = if !supported {
        Some("platform")
    } else if os
        .get("reducedTransparency")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
    {
        Some("os-reduced-transparency")
    } else if os
        .get("highContrast")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
    {
        Some("os-high-contrast")
    } else if transparency == "off" {
        Some("user")
    } else {
        None
    };
    let glass = blocked_by.is_none();
    let material = if !glass {
        "none"
    } else if window.get("chrome").and_then(serde_json::Value::as_str) == Some("macos") {
        "vibrancy"
    } else {
        "acrylic"
    };
    serde_json::json!({
        "theme": theme,
        "transparency": transparency,
        "look": "new",
        "effectiveTheme": effective_theme,
        "glassMode": if glass { transparency.as_str() } else { "off" },
        "glass": glass,
        "material": material,
        "blockedBy": blocked_by,
        "os": os,
    })
}

pub fn solid_window_background(effective_theme: &str) -> &'static str {
    if effective_theme == "light" {
        "#f3f1ec"
    } else {
        "#1f1e1c"
    }
}

pub fn window_symbol_color(effective_theme: &str) -> &'static str {
    if effective_theme == "light" {
        "#1f1e1c"
    } else {
        "#f3f1ec"
    }
}

fn canonical_ui_locale_tag(tag: &str) -> Option<String> {
    let raw = tag.trim().replace('_', "-");
    if raw.is_empty()
        || !regex::Regex::new(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*$")
            .expect("locale tag regex")
            .is_match(&raw)
    {
        return None;
    }
    let mut parts = Vec::new();
    for (index, part) in raw.split('-').enumerate() {
        let part = if index == 0 {
            part.to_lowercase()
        } else if part.len() == 2 && part.chars().all(|ch| ch.is_ascii_alphabetic()) {
            part.to_uppercase()
        } else if part.len() == 4 && part.chars().all(|ch| ch.is_ascii_alphabetic()) {
            let mut chars = part.chars();
            chars
                .next()
                .map(|first| {
                    first.to_uppercase().collect::<String>() + &chars.as_str().to_lowercase()
                })
                .unwrap_or_default()
        } else {
            part.to_string()
        };
        parts.push(part);
    }
    Some(parts.join("-"))
}

fn ui_language_of(tag: &str) -> String {
    tag.split('-').next().unwrap_or("").to_lowercase()
}

fn ui_language_intl_locale(id: &str) -> &'static str {
    if id == "pt-BR" { "pt-BR" } else { "en-US" }
}

pub fn match_system_language(system_locales: &[String]) -> serde_json::Value {
    for entry in system_locales {
        let Some(tag) = canonical_ui_locale_tag(entry) else {
            continue;
        };
        if tag.eq_ignore_ascii_case("en") {
            return serde_json::json!({"language":"en","osTag":tag});
        }
        if tag.eq_ignore_ascii_case("pt-BR") {
            return serde_json::json!({"language":"pt-BR","osTag":tag});
        }
        match ui_language_of(&tag).as_str() {
            "en" => return serde_json::json!({"language":"en","osTag":tag}),
            "pt" => return serde_json::json!({"language":"pt-BR","osTag":tag}),
            _ => {}
        }
    }
    serde_json::json!({"language":"en"})
}

fn os_tag_for_language(id: &str, system_locales: &[String]) -> Option<String> {
    for entry in system_locales {
        let Some(tag) = canonical_ui_locale_tag(entry) else {
            continue;
        };
        if ui_language_of(&tag) == ui_language_of(id) {
            return Some(tag);
        }
    }
    None
}

pub fn resolve_ui_language(preference: &str, system_locales: &[String]) -> serde_json::Value {
    if preference != "system" {
        let intl = os_tag_for_language(preference, system_locales)
            .unwrap_or_else(|| ui_language_intl_locale(preference).to_string());
        return serde_json::json!({
            "preference": preference,
            "language": preference,
            "intlLocale": intl,
            "systemLocales": system_locales,
        });
    }
    let matched = match_system_language(system_locales);
    let language = matched["language"].as_str().unwrap_or("en").to_string();
    let intl = matched
        .get("osTag")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| ui_language_intl_locale(&language).to_string());
    serde_json::json!({
        "preference": preference,
        "language": language,
        "intlLocale": intl,
        "systemLocales": system_locales,
    })
}

pub fn build_plan_message(plan: &serde_json::Value) -> String {
    let title = plan
        .get("title")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let path = plan
        .get("path")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let todo_lines = plan
        .get("todos")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(index, todo)| {
            format!(
                "{}. {}",
                index + 1,
                todo.get("content")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "Build the approved plan \"{title}\". Read the full plan at {path} as the single\nsource of truth, then implement it end-to-end and verify against its acceptance criteria\nbefore reporting done.\n\nTo-dos:\n{todo_lines}"
    )
}

pub fn approval_mode_meta() -> serde_json::Value {
    serde_json::json!([
        {"id":"request-approval","label":"Request approval","description":"Ask before edits, commands, and other risky actions."},
        {"id":"auto","label":"Auto","description":"Only ask for high-risk actions like deletes, git pushes, and REA operations."},
        {"id":"full-access","label":"Full access","description":"Never ask. Unrestricted access to your files."},
    ])
}

pub fn approval_action_risk(action: &str) -> &'static str {
    if action == "file.delete"
        || action == "git.write"
        || action == "rea.call"
        || action == "browser.control"
    {
        "high"
    } else {
        "medium"
    }
}

pub fn approval_should_prompt(mode: &str, action: &str, dangerous: bool) -> bool {
    if !dangerous || mode == "full-access" {
        return false;
    }
    if mode == "auto" {
        return approval_action_risk(action) == "high";
    }
    true
}

pub fn is_approval_mode(value: &str) -> bool {
    matches!(value, "request-approval" | "auto" | "full-access")
}

fn main_text_en(key: &str) -> String {
    match key {
        "main.menu.about" => "About {app}".to_string(),
        "main.menu.services" => "Services".to_string(),
        "main.menu.hide" => "Hide {app}".to_string(),
        "main.menu.hideOthers" => "Hide Others".to_string(),
        "main.menu.unhide" => "Show All".to_string(),
        "main.menu.quit" => "Quit {app}".to_string(),
        "main.menu.file" => "File".to_string(),
        "main.menu.close" => "Close Window".to_string(),
        "main.menu.edit" => "Edit".to_string(),
        "main.menu.undo" => "Undo".to_string(),
        "main.menu.redo" => "Redo".to_string(),
        "main.menu.cut" => "Cut".to_string(),
        "main.menu.copy" => "Copy".to_string(),
        "main.menu.paste" => "Paste".to_string(),
        "main.menu.pasteAndMatchStyle" => "Paste and Match Style".to_string(),
        "main.menu.delete" => "Delete".to_string(),
        "main.menu.selectAll" => "Select All".to_string(),
        "main.menu.view" => "View".to_string(),
        "main.menu.reload" => "Reload".to_string(),
        "main.menu.forceReload" => "Force Reload".to_string(),
        "main.menu.toggleDevTools" => "Toggle Developer Tools".to_string(),
        "main.menu.resetZoom" => "Actual Size".to_string(),
        "main.menu.zoomIn" => "Zoom In".to_string(),
        "main.menu.zoomOut" => "Zoom Out".to_string(),
        "main.menu.toggleFullScreen" => "Toggle Full Screen".to_string(),
        "main.menu.window" => "Window".to_string(),
        "main.menu.minimize" => "Minimize".to_string(),
        "main.menu.zoom" => "Zoom".to_string(),
        "main.menu.front" => "Bring All to Front".to_string(),
        "main.menu.help" => "Help".to_string(),
        "main.dialog.openWorkspaceTitle" => "Open Praxis Workspace".to_string(),
        "main.dialog.pngImage" => "PNG Image".to_string(),
        "main.notification.defaultTitle" => "Praxis agent".to_string(),
        "main.notification.finished" => "Agent finished its task.".to_string(),
        "main.notification.failed" => "Agent run failed: {message}".to_string(),
        "main.notification.permission" => "Agent needs permission: {reason}".to_string(),
        "main.notification.question" => "The agent is waiting for your answer.".to_string(),
        "main.about.modelAttribution" => "Tool search model: RERANK-03 weights, modified from IBM Granite Embedding (ibm-granite/granite-embedding-97m-multilingual-r2, Copyright IBM), Apache License 2.0. Downloaded on demand with its LICENSE and NOTICE.".to_string(),
        _ => key.to_string(),
    }
}

fn main_text_pt(key: &str) -> String {
    match key {
        "main.menu.about" => "Sobre o {app}".to_string(),
        "main.menu.services" => "Serviços".to_string(),
        "main.menu.hide" => "Ocultar {app}".to_string(),
        "main.menu.hideOthers" => "Ocultar Outros".to_string(),
        "main.menu.unhide" => "Mostrar Tudo".to_string(),
        "main.menu.quit" => "Encerrar {app}".to_string(),
        "main.menu.file" => "Arquivo".to_string(),
        "main.menu.close" => "Fechar Janela".to_string(),
        "main.menu.edit" => "Editar".to_string(),
        "main.menu.undo" => "Desfazer".to_string(),
        "main.menu.redo" => "Refazer".to_string(),
        "main.menu.cut" => "Recortar".to_string(),
        "main.menu.copy" => "Copiar".to_string(),
        "main.menu.paste" => "Colar".to_string(),
        "main.menu.pasteAndMatchStyle" => "Colar e Manter Estilo".to_string(),
        "main.menu.delete" => "Apagar".to_string(),
        "main.menu.selectAll" => "Selecionar Tudo".to_string(),
        "main.menu.view" => "Visualizar".to_string(),
        "main.menu.reload" => "Recarregar".to_string(),
        "main.menu.forceReload" => "Forçar Recarregamento".to_string(),
        "main.menu.toggleDevTools" => "Ferramentas do Desenvolvedor".to_string(),
        "main.menu.resetZoom" => "Tamanho Real".to_string(),
        "main.menu.zoomIn" => "Aumentar Zoom".to_string(),
        "main.menu.zoomOut" => "Diminuir Zoom".to_string(),
        "main.menu.toggleFullScreen" => "Tela Cheia".to_string(),
        "main.menu.window" => "Janela".to_string(),
        "main.menu.minimize" => "Minimizar".to_string(),
        "main.menu.zoom" => "Zoom".to_string(),
        "main.menu.front" => "Trazer Tudo para a Frente".to_string(),
        "main.menu.help" => "Ajuda".to_string(),
        "main.dialog.openWorkspaceTitle" => "Abrir workspace do Praxis".to_string(),
        "main.dialog.pngImage" => "Imagem PNG".to_string(),
        "main.notification.defaultTitle" => "Agente do Praxis".to_string(),
        "main.notification.finished" => "O agente terminou a tarefa.".to_string(),
        "main.notification.failed" => "A execução do agente falhou: {message}".to_string(),
        "main.notification.permission" => "O agente precisa de permissão: {reason}".to_string(),
        "main.notification.question" => "O agente está aguardando sua resposta.".to_string(),
        "main.about.modelAttribution" => "Modelo de busca de ferramentas: pesos RERANK-03, modificados a partir do IBM Granite Embedding (ibm-granite/granite-embedding-97m-multilingual-r2, Copyright IBM), Licença Apache 2.0. Baixado sob demanda com seus arquivos LICENSE e NOTICE.".to_string(),
        _ => String::new(),
    }
}

pub fn main_text(key: &str, locale: Option<&str>, vars: Option<&serde_json::Value>) -> String {
    let localized = if resolve_group_room_locale(locale) == "pt" {
        main_text_pt(key)
    } else {
        String::new()
    };
    let template = if localized.is_empty() {
        main_text_en(key)
    } else {
        localized
    };
    fill_catalog_text(&template, vars)
}

pub fn modus_text(key: &str, locale: Option<&str>, vars: Option<&serde_json::Value>) -> String {
    let template = match (key, resolve_group_room_locale(locale)) {
        ("modus.modelNotFound", "pt") => {
            "Este modelo não está mais disponível. Escolha outro provedor.".to_string()
        }
        ("modus.modelNotFound", "zh") => "此模型已不可用。请选择其他提供商。".to_string(),
        ("modus.modelNotFound", _) => {
            "This model is no longer available. Choose another provider.".to_string()
        }
        _ => key.to_string(),
    };
    fill_catalog_text(&template, vars)
}
