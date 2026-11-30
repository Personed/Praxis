use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct CommitTipDecorations {
    #[serde(rename = "isHead")]
    pub is_head: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(rename = "hasRemote")]
    pub has_remote: bool,
    pub tags: Vec<String>,
}

/// Parse git `%D` decoration names into the dense commit-row tip model.
pub fn commit_decorations(refs: &[String]) -> CommitTipDecorations {
    let mut is_head = false;
    let mut branch: Option<String> = None;
    let mut tags = Vec::new();
    let mut other = Vec::new();

    for raw in refs {
        let reference = raw.trim();
        if reference.is_empty() {
            continue;
        }
        if reference == "HEAD" {
            is_head = true;
            continue;
        }
        if let Some(target) = reference.strip_prefix("HEAD -> ") {
            is_head = true;
            branch = Some(target.to_string());
            continue;
        }
        if let Some(tag) = reference.strip_prefix("tag: ") {
            tags.push(tag.to_string());
            continue;
        }
        other.push(reference.to_string());
    }

    if branch.is_none() {
        branch = other
            .iter()
            .find(|reference| !reference.contains('/'))
            .or_else(|| other.first())
            .cloned();
    }
    let has_remote = other.iter().any(|reference| reference == "origin/HEAD")
        || branch.as_ref().is_some_and(|branch| {
            other
                .iter()
                .any(|reference| reference != branch && reference.ends_with(&format!("/{branch}")))
        });

    CommitTipDecorations {
        is_head,
        branch,
        has_remote,
        tags,
    }
}
