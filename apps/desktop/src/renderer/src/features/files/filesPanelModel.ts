import type { FileEntry, FileReadResult } from "../../../../shared/contracts";

/**
 * Pure Files panel model (path matching, tree flattening/filtering, dirty and
 * switch/reveal decisions, viewer mode). Shared with `modus-ui-contracts`
 * through `ui-contracts/agent/files-panel.cases.json`; IPC, watchers, Monaco
 * and React state stay in `FilesPanel.tsx`.
 */

export const DEFAULT_TREE_WIDTH = 240;
export const MIN_TREE_WIDTH = 180;
export const MAX_TREE_WIDTH = 480;

export type FlatNode = { entry: FileEntry; depth: number };

/** Tree on the left: dragging the divider right widens it, clamped to [min, max]. */
export function clampTreeWidth(startWidth: number, startX: number, clientX: number): number {
  return Math.min(MAX_TREE_WIDTH, Math.max(MIN_TREE_WIDTH, startWidth + clientX - startX));
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path);
}

export function joinWorkspacePath(cwd: string, rel: string): string {
  if (/^[a-zA-Z]:[\\/]/.test(rel) || rel.startsWith("/") || rel.startsWith("\\\\")) {
    return rel;
  }
  const sep = cwd.includes("\\") ? "\\" : "/";
  return `${cwd.replace(/[\\/]+$/, "")}${sep}${rel.replace(/^[\\/]+/, "").replace(/\//g, sep)}`;
}

export function normalizeFilesPath(path: string): string {
  return path.replace(/\\/g, "/").toLowerCase();
}

export function sameFilesPath(a: string, b: string): boolean {
  return normalizeFilesPath(a) === normalizeFilesPath(b);
}

/** True when the open buffer should reload from disk for this change burst. */
export function openFileAffected(openPath: string, changed: string[]): boolean {
  if (changed.length === 0) {
    return true;
  }
  const open = normalizeFilesPath(openPath);
  return changed.some((p) => {
    const hit = normalizeFilesPath(p);
    return open === hit || open.startsWith(`${hit}/`);
  });
}

/** A change event belongs to this panel: the watched root once known, else `cwd`. */
export function filesChangeEventMatches(
  eventCwd: string,
  watchedRoot: string | undefined,
  cwd: string,
): boolean {
  return sameFilesPath(eventCwd, watchedRoot ? watchedRoot : cwd);
}

export function fileNameOf(file: Pick<FileReadResult, "relativePath"> | undefined): string {
  return file?.relativePath.split("/").filter(Boolean).at(-1) ?? "";
}

/** Editable text of a read: binary or truncated reads have none. */
export function editableFileContent(
  file: Pick<FileReadResult, "binary" | "truncated" | "content">,
): string | undefined {
  return file.binary || file.truncated ? undefined : file.content;
}

export function isFilesDraftDirty(
  hasFile: boolean,
  savedContent: string | undefined,
  draftContent: string | undefined,
): boolean {
  return (
    hasFile &&
    savedContent !== undefined &&
    draftContent !== undefined &&
    draftContent !== savedContent
  );
}

/** Watch reload of the open file: skip the echo of our own write / no-op bursts. */
export function isFilesWatchEcho(
  file: Pick<FileReadResult, "binary" | "truncated" | "content">,
  savedContent: string | undefined,
): boolean {
  const nextText = editableFileContent(file);
  return nextText !== undefined && nextText === savedContent;
}

/** Workspace-relative ancestor directories to expand for a reveal, root first. */
export function revealAncestorDirs(relativePath: string): string[] {
  const parts = relativePath.split("/").filter(Boolean);
  const out: string[] = [];
  let acc = "";
  for (let i = 0; i < parts.length - 1; i += 1) {
    acc = acc ? `${acc}/${parts[i]}` : (parts[i] ?? "");
    out.push(acc);
  }
  return out;
}

/** Clicking a tree file: keep the open dirty draft, ask first, or load now. */
export type FilesOpenDecision = "keep" | "ask" | "proceed";

export function filesOpenDecision(
  dirty: boolean,
  currentPath: string | undefined,
  targetPath: string,
): FilesOpenDecision {
  if (dirty && current(currentPath) && sameFilesPath(currentPath ?? "", targetPath)) {
    return "keep";
  }
  return filesSwitchDecision(dirty, currentPath, targetPath);
}

/** Leaving the open file: Save / Discard / Cancel only for a different dirty file. */
export function filesSwitchDecision(
  dirty: boolean,
  currentPath: string | undefined,
  targetPath: string,
): "ask" | "proceed" {
  return dirty && current(currentPath) && !sameFilesPath(currentPath ?? "", targetPath)
    ? "ask"
    : "proceed";
}

/** External reveal (C2.2): same dirty file keeps its draft, a different one asks. */
export type FilesRevealDecision =
  | { kind: "keepDraft"; notice: boolean }
  | { kind: "ask" }
  | { kind: "show" };

export function filesRevealDecision(
  dirty: boolean,
  currentPath: string | undefined,
  revealedPath: string,
  hasLine: boolean,
): FilesRevealDecision {
  if (dirty && current(currentPath)) {
    return sameFilesPath(currentPath ?? "", revealedPath)
      ? { kind: "keepDraft", notice: hasLine }
      : { kind: "ask" };
  }
  return { kind: "show" };
}

function current(path: string | undefined): boolean {
  return Boolean(path);
}

/** Visible rows of the expanded tree (DFS; directory listings are pre-sorted). */
export function flattenFileTree(
  rootEntries: FileEntry[],
  expanded: ReadonlySet<string>,
  childrenByPath: ReadonlyMap<string, FileEntry[]>,
): FlatNode[] {
  const out: FlatNode[] = [];
  const walk = (entries: FileEntry[], depth: number): void => {
    for (const entry of entries) {
      out.push({ entry, depth });
      if (entry.kind === "directory" && expanded.has(entry.path)) {
        const children = childrenByPath.get(entry.path);
        if (children) {
          walk(children, depth + 1);
        }
      }
    }
  };
  walk(rootEntries, 0);
  return out;
}

export function filterFileRows(rows: FlatNode[], query: string): FlatNode[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter(({ entry }) =>
    `${entry.name} ${entry.relativePath}`.toLowerCase().includes(needle),
  );
}

/** Tree column body: a placeholder message, or the rows. */
export type FileTreeListState = "noWorkspace" | "empty" | "noMatches" | "rows";

export function fileTreeListState(
  cwd: string | undefined,
  rowCount: number,
  visibleCount: number,
): FileTreeListState {
  if (rowCount === 0) return cwd ? "empty" : "noWorkspace";
  return visibleCount === 0 ? "noMatches" : "rows";
}

export function fileRowPaddingLeft(depth: number): number {
  return 8 + depth * 12;
}

export type FileBreadcrumbModel = {
  root: string;
  title: string;
  parts: { label: string; key: string; last: boolean }[];
};

export function fileBreadcrumbModel(
  cwd: string | undefined,
  relativePath: string | undefined,
  workspaceFallback: string,
): FileBreadcrumbModel {
  const root = cwd?.split(/[\\/]/).filter(Boolean).at(-1) ?? workspaceFallback;
  const labels = relativePath?.split("/").filter(Boolean) ?? [];
  return {
    root,
    title: relativePath ?? root,
    parts: labels.map((label, index) => ({
      label,
      key: labels.slice(0, index + 1).join("/"),
      last: index === labels.length - 1,
    })),
  };
}

/** Right column body for the open file. */
export type FileViewerMode =
  | { kind: "error" }
  | { kind: "empty" }
  | { kind: "binaryNoPreview" }
  | { kind: "preview" }
  | { kind: "markdown" }
  | { kind: "code"; readOnly: boolean };

export function fileViewerMode(
  cwd: string | undefined,
  file: Pick<FileReadResult, "path" | "binary" | "truncated"> | undefined,
  error: string | undefined,
): FileViewerMode {
  if (error) return { kind: "error" };
  if (!file) return { kind: "empty" };
  if (file.binary) return cwd ? { kind: "preview" } : { kind: "binaryNoPreview" };
  if (isMarkdownPath(file.path)) return { kind: "markdown" };
  // Truncated reads must stay read-only — saving would clobber the unread tail.
  return { kind: "code", readOnly: file.truncated };
}

export function parentFilesPath(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index > 0 ? path.slice(0, index) : ".";
}
