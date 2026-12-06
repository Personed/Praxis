import type { WorkspaceInfo } from "../../shared/contracts";
import { archiveWorkspaceSessions, deleteWorkspaceSessions } from "../agent/session-lifecycle";
import { listProjectWorkspaces, removeWorkspace } from "./workspace-store";

/** Soft-archive a project's visible chats. Returns count archived. */
export async function archiveProjectChats(id: string): Promise<number> {
  return archiveWorkspaceSessions(id);
}

/** Permanently delete a project's chats. Returns count deleted. */
export async function deleteProjectChats(id: string): Promise<number> {
  return deleteWorkspaceSessions(id);
}

/**
 * Remove a project from Modus: tear down all of its sessions first (no orphaned
 * runtimes/checkpoints), then drop the workspace row. Files on disk are kept.
 */
export async function removeProject(id: string): Promise<WorkspaceInfo[]> {
  // Browser surfaces are part of the workspace lifetime: settle their captures
  // with the workspace trigger before sessions/workspace rows are removed.
  const { closeBrowserWorkspace } = await import("../browser/browser-service");
  await closeBrowserWorkspace(id);
  // Everything goes, legacy group members included; the group rows cascade with the workspace row.
  await deleteWorkspaceSessions(id, { includeGroupMembers: true });
  removeWorkspace(id);
  return listProjectWorkspaces();
}
