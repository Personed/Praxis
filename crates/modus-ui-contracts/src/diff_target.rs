use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum DiffTarget {
    Unstaged,
    Staged,
    Commit {
        commit: String,
    },
    Branch {
        #[serde(skip_serializing_if = "Option::is_none")]
        base: Option<String>,
    },
    LastTurn {
        #[serde(rename = "sessionId")]
        session_id: String,
    },
}

/// Resolve the authoritative comparison selected by the Git review panel.
pub fn diff_target_for_scope(
    scope: &str,
    session_id: Option<&str>,
    commit: Option<&str>,
    base: Option<&str>,
) -> Option<DiffTarget> {
    match scope {
        "unstaged" => Some(DiffTarget::Unstaged),
        "staged" => Some(DiffTarget::Staged),
        "commit" => commit.map(|commit| DiffTarget::Commit {
            commit: commit.to_string(),
        }),
        "branch" => Some(DiffTarget::Branch {
            base: base.map(str::to_string),
        }),
        "last-turn" => session_id.map(|session_id| DiffTarget::LastTurn {
            session_id: session_id.to_string(),
        }),
        _ => None,
    }
}

/// Case/separator-normalized workspace path used only for identity comparisons.
pub fn normalize_diff_path(path: Option<&str>) -> String {
    path.unwrap_or("")
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}
