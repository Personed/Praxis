//! Files panel pure model, mirroring `features/files/filesPanelModel.ts`
//! through `ui-contracts/agent/files-panel.cases.json`. File reads/writes,
//! watchers, Monaco, navigation and panel state stay host-bound.

use std::collections::{HashMap, HashSet};

use serde::Deserialize;

use crate::provider_form::js_trim;

const BACKSLASH: char = '\u{5c}';
const PATH_SEPARATORS: [char; 2] = ['/', BACKSLASH];

pub const FILES_DEFAULT_TREE_WIDTH: f64 = 240.0;
pub const FILES_MIN_TREE_WIDTH: f64 = 180.0;
pub const FILES_MAX_TREE_WIDTH: f64 = 480.0;

/// Dragging the divider right widens the tree, clamped to `[min, max]`.
pub fn clamp_tree_width(start_width: f64, start_x: f64, client_x: f64) -> f64 {
    FILES_MAX_TREE_WIDTH.min(FILES_MIN_TREE_WIDTH.max(start_width + client_x - start_x))
}

/// `/\.(md|markdown|mdx)$/i` (ASCII-only case folding, like a non-unicode JS regex).
pub fn is_markdown_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    [".md", ".markdown", ".mdx"].iter().any(|suffix| {
        bytes.len() >= suffix.len()
            && bytes[bytes.len() - suffix.len()..].eq_ignore_ascii_case(suffix.as_bytes())
    })
}

pub fn join_workspace_path(cwd: &str, rel: &str) -> String {
    let bytes = rel.as_bytes();
    let drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && PATH_SEPARATORS.contains(&(bytes[2] as char));
    let unc: String = [BACKSLASH, BACKSLASH].iter().collect();
    if drive || rel.starts_with('/') || rel.starts_with(&unc) {
        return rel.to_string();
    }
    let sep = if cwd.contains(BACKSLASH) {
        BACKSLASH
    } else {
        '/'
    };
    let base = cwd.trim_end_matches(PATH_SEPARATORS);
    let tail = rel
        .trim_start_matches(PATH_SEPARATORS)
        .replace('/', &sep.to_string());
    format!("{base}{sep}{tail}")
}

pub fn normalize_files_path(path: &str) -> String {
    path.replace(BACKSLASH, "/").to_lowercase()
}

pub fn same_files_path(a: &str, b: &str) -> bool {
    normalize_files_path(a) == normalize_files_path(b)
}

/// True when the open buffer should reload from disk for this change burst.
pub fn open_file_affected<S: AsRef<str>>(open_path: &str, changed: &[S]) -> bool {
    if changed.is_empty() {
        return true;
    }
    let open = normalize_files_path(open_path);
    changed.iter().any(|path| {
        let hit = normalize_files_path(path.as_ref());
        open == hit || open.starts_with(&format!("{hit}/"))
    })
}

/// A change event belongs to the panel: the watched root once known, else `cwd`.
pub fn files_change_event_matches(event_cwd: &str, watched_root: Option<&str>, cwd: &str) -> bool {
    same_files_path(
        event_cwd,
        watched_root.filter(|root| !root.is_empty()).unwrap_or(cwd),
    )
}

pub fn file_name_of(relative_path: Option<&str>) -> String {
    relative_path
        .and_then(|path| path.split('/').filter(|part| !part.is_empty()).next_back())
        .unwrap_or("")
        .to_string()
}

/// Editable text of a read: binary or truncated reads have none.
pub fn editable_file_content(binary: bool, truncated: bool, content: &str) -> Option<&str> {
    if binary || truncated {
        None
    } else {
        Some(content)
    }
}

pub fn is_files_draft_dirty(has_file: bool, saved: Option<&str>, draft: Option<&str>) -> bool {
    match (saved, draft) {
        (Some(saved), Some(draft)) => has_file && draft != saved,
        _ => false,
    }
}

/// Watch reload of the open file: skip the echo of our own write / no-op bursts.
pub fn is_files_watch_echo(
    binary: bool,
    truncated: bool,
    content: &str,
    saved: Option<&str>,
) -> bool {
    editable_file_content(binary, truncated, content).is_some_and(|next| Some(next) == saved)
}

/// Workspace-relative ancestor directories to expand for a reveal, root first.
pub fn reveal_ancestor_dirs(relative_path: &str) -> Vec<String> {
    let parts: Vec<&str> = relative_path
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    let mut out = Vec::new();
    let mut acc = String::new();
    for part in parts.iter().take(parts.len().saturating_sub(1)) {
        if !acc.is_empty() {
            acc.push('/');
        }
        acc.push_str(part);
        out.push(acc.clone());
    }
    out
}

/// Clicking a tree file: keep the open dirty draft, ask first, or load now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FilesOpenDecision {
    Keep,
    Ask,
    Proceed,
}

impl FilesOpenDecision {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Keep => "keep",
            Self::Ask => "ask",
            Self::Proceed => "proceed",
        }
    }
}

fn has_current(path: Option<&str>) -> bool {
    path.is_some_and(|path| !path.is_empty())
}

pub fn files_open_decision(
    dirty: bool,
    current_path: Option<&str>,
    target_path: &str,
) -> FilesOpenDecision {
    if dirty
        && has_current(current_path)
        && same_files_path(current_path.unwrap_or(""), target_path)
    {
        return FilesOpenDecision::Keep;
    }
    files_switch_decision(dirty, current_path, target_path)
}

/// Leaving the open file: Save / Discard / Cancel only for a different dirty file.
/// Returns [`FilesOpenDecision::Ask`] or [`FilesOpenDecision::Proceed`].
pub fn files_switch_decision(
    dirty: bool,
    current_path: Option<&str>,
    target_path: &str,
) -> FilesOpenDecision {
    if dirty
        && has_current(current_path)
        && !same_files_path(current_path.unwrap_or(""), target_path)
    {
        FilesOpenDecision::Ask
    } else {
        FilesOpenDecision::Proceed
    }
}

/// External reveal: same dirty file keeps its draft, a different one asks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FilesRevealDecision {
    KeepDraft { notice: bool },
    Ask,
    Show,
}

pub fn files_reveal_decision(
    dirty: bool,
    current_path: Option<&str>,
    revealed_path: &str,
    has_line: bool,
) -> FilesRevealDecision {
    if dirty && has_current(current_path) {
        if same_files_path(current_path.unwrap_or(""), revealed_path) {
            FilesRevealDecision::KeepDraft { notice: has_line }
        } else {
            FilesRevealDecision::Ask
        }
    } else {
        FilesRevealDecision::Show
    }
}

/// `FileEntry` fields the tree model reads.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTreeEntry {
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub kind: String,
}

impl FileTreeEntry {
    pub fn is_directory(&self) -> bool {
        self.kind == "directory"
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FlatFileRow<'a> {
    pub entry: &'a FileTreeEntry,
    pub depth: usize,
}

/// Visible rows of the expanded tree (DFS; directory listings are pre-sorted).
pub fn flatten_file_tree<'a>(
    root_entries: &'a [FileTreeEntry],
    expanded: &HashSet<String>,
    children_by_path: &'a HashMap<String, Vec<FileTreeEntry>>,
) -> Vec<FlatFileRow<'a>> {
    fn walk<'a>(
        entries: &'a [FileTreeEntry],
        depth: usize,
        expanded: &HashSet<String>,
        children_by_path: &'a HashMap<String, Vec<FileTreeEntry>>,
        out: &mut Vec<FlatFileRow<'a>>,
    ) {
        for entry in entries {
            out.push(FlatFileRow { entry, depth });
            if entry.is_directory() && expanded.contains(&entry.path) {
                if let Some(children) = children_by_path.get(&entry.path) {
                    walk(children, depth + 1, expanded, children_by_path, out);
                }
            }
        }
    }
    let mut out = Vec::new();
    walk(root_entries, 0, expanded, children_by_path, &mut out);
    out
}

pub fn filter_file_rows<'a>(rows: &[FlatFileRow<'a>], query: &str) -> Vec<FlatFileRow<'a>> {
    let needle = js_trim(query).to_lowercase();
    if needle.is_empty() {
        return rows.to_vec();
    }
    rows.iter()
        .filter(|row| {
            format!("{} {}", row.entry.name, row.entry.relative_path)
                .to_lowercase()
                .contains(&needle)
        })
        .copied()
        .collect()
}

/// Tree column body: a placeholder message, or the rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileTreeListState {
    NoWorkspace,
    Empty,
    NoMatches,
    Rows,
}

impl FileTreeListState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NoWorkspace => "noWorkspace",
            Self::Empty => "empty",
            Self::NoMatches => "noMatches",
            Self::Rows => "rows",
        }
    }

    /// `files.*` catalog key of the placeholder message.
    pub fn text_key(self) -> Option<&'static str> {
        match self {
            Self::NoWorkspace => Some("files.noWorkspace"),
            Self::Empty => Some("files.empty"),
            Self::NoMatches => Some("files.noMatches"),
            Self::Rows => None,
        }
    }
}

pub fn file_tree_list_state(
    cwd: Option<&str>,
    row_count: usize,
    visible_count: usize,
) -> FileTreeListState {
    if row_count == 0 {
        if has_current(cwd) {
            FileTreeListState::Empty
        } else {
            FileTreeListState::NoWorkspace
        }
    } else if visible_count == 0 {
        FileTreeListState::NoMatches
    } else {
        FileTreeListState::Rows
    }
}

pub fn file_row_padding_left(depth: usize) -> usize {
    8 + depth * 12
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileBreadcrumbPart {
    pub label: String,
    pub key: String,
    pub last: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileBreadcrumbModel {
    pub root: String,
    pub title: String,
    pub parts: Vec<FileBreadcrumbPart>,
}

pub fn file_breadcrumb_model(
    cwd: Option<&str>,
    relative_path: Option<&str>,
    workspace_fallback: &str,
) -> FileBreadcrumbModel {
    let root = cwd
        .and_then(|cwd| {
            cwd.split(PATH_SEPARATORS)
                .filter(|part| !part.is_empty())
                .next_back()
        })
        .unwrap_or(workspace_fallback)
        .to_string();
    let labels: Vec<&str> = relative_path
        .map(|path| path.split('/').filter(|part| !part.is_empty()).collect())
        .unwrap_or_default();
    let parts = labels
        .iter()
        .enumerate()
        .map(|(index, label)| FileBreadcrumbPart {
            label: (*label).to_string(),
            key: labels[..=index].join("/"),
            last: index + 1 == labels.len(),
        })
        .collect();
    FileBreadcrumbModel {
        title: relative_path
            .map(str::to_string)
            .unwrap_or_else(|| root.clone()),
        root,
        parts,
    }
}

/// Fields of the open read the viewer mode depends on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileViewerInput<'a> {
    pub path: &'a str,
    pub binary: bool,
    pub truncated: bool,
}

/// Right column body for the open file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileViewerMode {
    Error,
    Empty,
    BinaryNoPreview,
    Preview,
    Markdown,
    Code { read_only: bool },
}

pub fn file_viewer_mode(
    cwd: Option<&str>,
    file: Option<FileViewerInput<'_>>,
    error: Option<&str>,
) -> FileViewerMode {
    if error.is_some_and(|error| !error.is_empty()) {
        return FileViewerMode::Error;
    }
    let Some(file) = file else {
        return FileViewerMode::Empty;
    };
    if file.binary {
        return if has_current(cwd) {
            FileViewerMode::Preview
        } else {
            FileViewerMode::BinaryNoPreview
        };
    }
    if is_markdown_path(file.path) {
        return FileViewerMode::Markdown;
    }
    // Truncated reads stay read-only: saving would clobber the unread tail.
    FileViewerMode::Code {
        read_only: file.truncated,
    }
}

pub fn parent_files_path(path: &str) -> String {
    match path.rfind(PATH_SEPARATORS) {
        Some(index) if index > 0 => path[..index].to_string(),
        _ => ".".to_string(),
    }
}
