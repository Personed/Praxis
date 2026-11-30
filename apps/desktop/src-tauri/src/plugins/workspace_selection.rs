//! The workspace each app window has selected (`workspace:select`), keyed by
//! window label. Workspace-scoped plugins resolve the caller's scope here.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

#[derive(Default)]
pub(crate) struct WorkspaceSelections {
  selections: Mutex<HashMap<String, String>>,
}

impl WorkspaceSelections {
  fn with<R>(&self, apply: impl FnOnce(&mut HashMap<String, String>) -> R) -> R {
    let mut selections = self.selections.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    apply(&mut selections)
  }

  /// `None` clears the window's selection (the Chats inbox or no workspace).
  pub(crate) fn set(&self, window_label: &str, workspace_id: Option<String>) {
    self.with(|selections| match workspace_id {
      Some(workspace_id) => {
        selections.insert(window_label.to_string(), workspace_id);
      }
      None => {
        selections.remove(window_label);
      }
    });
  }

  /// The caller window's selected workspace, for workspace-scoped plugins.
  #[allow(dead_code)]
  pub(crate) fn get(&self, window_label: &str) -> Option<String> {
    self.with(|selections| selections.get(window_label).cloned())
  }

  /// Drops every window's selection of a removed workspace.
  #[allow(dead_code)]
  pub(crate) fn clear_workspace(&self, workspace_id: &str) {
    self.with(|selections| selections.retain(|_, selected| selected != workspace_id));
  }

  pub(crate) fn clear_window(&self, window_label: &str) {
    self.set(window_label, None);
  }
}

pub(crate) fn workspace_selections() -> &'static WorkspaceSelections {
  static SELECTIONS: OnceLock<WorkspaceSelections> = OnceLock::new();
  SELECTIONS.get_or_init(WorkspaceSelections::default)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn tracks_selection_per_window_and_clears_by_window_or_workspace() {
    let selections = WorkspaceSelections::default();
    selections.set("main", Some("w1".to_string()));
    selections.set("second", Some("w1".to_string()));
    selections.set("third", Some("w2".to_string()));
    assert_eq!(selections.get("main").as_deref(), Some("w1"));
    assert_eq!(selections.get("missing"), None);

    selections.set("main", None);
    assert_eq!(selections.get("main"), None);

    selections.clear_workspace("w1");
    assert_eq!(selections.get("second"), None);
    assert_eq!(selections.get("third").as_deref(), Some("w2"));

    selections.clear_window("third");
    assert_eq!(selections.get("third"), None);
  }
}
