use std::collections::{HashMap, HashSet};

use modus_ui_contracts::{
    FileTreeEntry, FileViewerInput, FileViewerMode, FilesRevealDecision, FlatFileRow,
    clamp_tree_width, editable_file_content, file_breadcrumb_model, file_name_of,
    file_row_padding_left, file_tree_list_state, file_viewer_mode, files_change_event_matches,
    files_open_decision, files_reveal_decision, files_switch_decision, filter_file_rows,
    flatten_file_tree, is_files_draft_dirty, is_files_watch_echo, is_markdown_path,
    join_workspace_path, normalize_files_path, open_file_affected, parent_files_path,
    reveal_ancestor_dirs, same_files_path,
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: Value,
    expected: Value,
}

fn s<'a>(input: &'a Value, key: &str) -> &'a str {
    input[key]
        .as_str()
        .unwrap_or_else(|| panic!("{key} string"))
}

fn o<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input.get(key).and_then(Value::as_str)
}

fn b(input: &Value, key: &str) -> bool {
    input[key].as_bool().unwrap_or_else(|| panic!("{key} bool"))
}

fn n(input: &Value, key: &str) -> f64 {
    input[key]
        .as_f64()
        .unwrap_or_else(|| panic!("{key} number"))
}

fn rows_json(rows: &[FlatFileRow<'_>]) -> Value {
    Value::Array(
        rows.iter()
            .map(|row| json!({ "path": row.entry.path, "depth": row.depth }))
            .collect(),
    )
}

fn run(operation: &str, input: &Value) -> Value {
    let root: Vec<FileTreeEntry> =
        serde_json::from_value(input.get("root").cloned().unwrap_or(json!([]))).expect("root");
    let children: HashMap<String, Vec<FileTreeEntry>> =
        serde_json::from_value(input.get("children").cloned().unwrap_or(json!({})))
            .expect("children");
    let expanded: HashSet<String> =
        serde_json::from_value(input.get("expanded").cloned().unwrap_or(json!([])))
            .expect("expanded");
    let file = &input["file"];
    match operation {
        "clampTreeWidth" => {
            json!(clamp_tree_width(
                n(input, "startWidth"),
                n(input, "startX"),
                n(input, "clientX")
            ))
        }
        "isMarkdownPath" => json!(is_markdown_path(s(input, "path"))),
        "joinWorkspacePath" => json!(join_workspace_path(s(input, "cwd"), s(input, "rel"))),
        "normalizeFilesPath" => json!(normalize_files_path(s(input, "path"))),
        "sameFilesPath" => json!(same_files_path(s(input, "a"), s(input, "b"))),
        "openFileAffected" => {
            let changed: Vec<String> =
                serde_json::from_value(input["changed"].clone()).expect("changed");
            json!(open_file_affected(s(input, "openPath"), &changed))
        }
        "filesChangeEventMatches" => json!(files_change_event_matches(
            s(input, "eventCwd"),
            o(input, "watchedRoot"),
            s(input, "cwd"),
        )),
        "fileNameOf" => json!(file_name_of(o(input, "relativePath"))),
        "editableFileContent" => json!(editable_file_content(
            b(input, "binary"),
            b(input, "truncated"),
            s(input, "content"),
        )),
        "isFilesDraftDirty" => json!(is_files_draft_dirty(
            b(input, "hasFile"),
            o(input, "savedContent"),
            o(input, "draftContent"),
        )),
        "isFilesWatchEcho" => json!(is_files_watch_echo(
            b(file, "binary"),
            b(file, "truncated"),
            s(file, "content"),
            o(input, "savedContent"),
        )),
        "revealAncestorDirs" => json!(reveal_ancestor_dirs(s(input, "relativePath"))),
        "filesOpenDecision" => json!(
            files_open_decision(
                b(input, "dirty"),
                o(input, "currentPath"),
                s(input, "targetPath")
            )
            .as_str()
        ),
        "filesSwitchDecision" => json!(
            files_switch_decision(
                b(input, "dirty"),
                o(input, "currentPath"),
                s(input, "targetPath")
            )
            .as_str()
        ),
        "filesRevealDecision" => match files_reveal_decision(
            b(input, "dirty"),
            o(input, "currentPath"),
            s(input, "revealedPath"),
            b(input, "hasLine"),
        ) {
            FilesRevealDecision::KeepDraft { notice } => {
                json!({ "kind": "keepDraft", "notice": notice })
            }
            FilesRevealDecision::Ask => json!({ "kind": "ask" }),
            FilesRevealDecision::Show => json!({ "kind": "show" }),
        },
        "flattenFileTree" => rows_json(&flatten_file_tree(&root, &expanded, &children)),
        "filterFileRows" => rows_json(&filter_file_rows(
            &flatten_file_tree(&root, &expanded, &children),
            s(input, "query"),
        )),
        "fileTreeListState" => json!(
            file_tree_list_state(
                o(input, "cwd"),
                n(input, "rowCount") as usize,
                n(input, "visibleCount") as usize,
            )
            .as_str()
        ),
        "fileRowPaddingLeft" => json!(file_row_padding_left(n(input, "depth") as usize)),
        "fileBreadcrumbModel" => {
            let model = file_breadcrumb_model(
                o(input, "cwd"),
                o(input, "relativePath"),
                s(input, "workspaceFallback"),
            );
            json!({
                "root": model.root,
                "title": model.title,
                "parts": model.parts.iter().map(|part| json!({
                    "label": part.label,
                    "key": part.key,
                    "last": part.last,
                })).collect::<Vec<_>>(),
            })
        }
        "fileViewerMode" => {
            let viewer = file.get("path").map(|_| FileViewerInput {
                path: s(file, "path"),
                binary: b(file, "binary"),
                truncated: b(file, "truncated"),
            });
            match file_viewer_mode(o(input, "cwd"), viewer, o(input, "error")) {
                FileViewerMode::Error => json!({ "kind": "error" }),
                FileViewerMode::Empty => json!({ "kind": "empty" }),
                FileViewerMode::BinaryNoPreview => json!({ "kind": "binaryNoPreview" }),
                FileViewerMode::Preview => json!({ "kind": "preview" }),
                FileViewerMode::Markdown => json!({ "kind": "markdown" }),
                FileViewerMode::Code { read_only } => {
                    json!({ "kind": "code", "readOnly": read_only })
                }
            }
        }
        "parentFilesPath" => json!(parent_files_path(s(input, "path"))),
        other => panic!("unknown operation {other}"),
    }
}

#[test]
fn files_panel_model_matches_shared_typescript_fixture() {
    let raw = include_str!("../../../apps/desktop/ui-contracts/agent/files-panel.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.version, 1);
    assert_eq!(fixture.cases.len(), 111);
    for case in fixture.cases {
        let actual = run(&case.operation, &case.input);
        let matches = match (actual.as_f64(), case.expected.as_f64()) {
            (Some(a), Some(e)) => a == e,
            _ => actual == case.expected,
        };
        assert!(matches, "{}: {actual} != {}", case.name, case.expected);
    }
}
