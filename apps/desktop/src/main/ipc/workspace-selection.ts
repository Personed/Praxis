const selections = new Map<object, string>();
const listeners = new Set<(workspaceId: string | undefined) => void>();

export function setSelectedWorkspace(sender: object, workspaceId: string | undefined): void {
  if (workspaceId) {
    selections.set(sender, workspaceId);
  } else {
    selections.delete(sender);
  }
  for (const listener of listeners) {
    try {
      listener(workspaceId);
    } catch {
      // Selection observers must never change workspace-selection semantics.
    }
  }
}

export function isWorkspaceSelected(workspaceId: string): boolean {
  for (const selectedWorkspaceId of selections.values()) {
    if (selectedWorkspaceId === workspaceId) return true;
  }
  return false;
}

export function onWorkspaceSelection(
  listener: (workspaceId: string | undefined) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSelectedWorkspace(sender: object): string | undefined {
  return selections.get(sender);
}

export function clearSelectedWorkspace(workspaceId: string): void {
  for (const [sender, selectedWorkspaceId] of selections) {
    if (selectedWorkspaceId === workspaceId) selections.delete(sender);
  }
}

export function clearSenderWorkspaceSelection(sender: object): void {
  selections.delete(sender);
}
