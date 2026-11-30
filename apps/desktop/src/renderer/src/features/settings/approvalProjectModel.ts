import type { WorkspaceInfo } from "../../../../shared/contracts";

/** Final path segment used when a workspace has no explicit display name. */
export function approvalProjectLabel(rootPath: string, fallback: string): string {
  return rootPath.replaceAll("\\", "/").split("/").filter(Boolean).at(-1) ?? fallback;
}

/** Ordered, de-duplicated project tabs with the current workspace first. */
export function approvalProjectTabs(
  cwd: string | undefined,
  workspaces: WorkspaceInfo[],
  fallback: string,
): Array<{ rootPath: string; displayName: string }> {
  const seen = new Set<string>();
  const tabs: Array<{ rootPath: string; displayName: string }> = [];
  const push = (rootPath: string, displayName: string): void => {
    if (!rootPath || seen.has(rootPath)) return;
    seen.add(rootPath);
    tabs.push({
      rootPath,
      displayName: displayName || approvalProjectLabel(rootPath, fallback),
    });
  };
  if (cwd) push(cwd, workspaces.find((workspace) => workspace.rootPath === cwd)?.displayName ?? "");
  for (const workspace of workspaces) push(workspace.rootPath, workspace.displayName);
  return tabs;
}
