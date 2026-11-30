import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FileEntry, FileReadResult } from "../../../../shared/contracts";
import {
  clampTreeWidth,
  editableFileContent,
  fileBreadcrumbModel,
  fileNameOf,
  fileRowPaddingLeft,
  filesChangeEventMatches,
  filesOpenDecision,
  filesRevealDecision,
  filesSwitchDecision,
  fileTreeListState,
  fileViewerMode,
  filterFileRows,
  flattenFileTree,
  isFilesDraftDirty,
  isFilesWatchEcho,
  isMarkdownPath,
  joinWorkspacePath,
  normalizeFilesPath,
  openFileAffected,
  parentFilesPath,
  revealAncestorDirs,
  sameFilesPath,
} from "./filesPanelModel";

type Input = Record<string, unknown> & {
  root?: FileEntry[];
  children?: Record<string, FileEntry[]>;
  expanded?: string[];
};

function treeRows(input: Input) {
  return flattenFileTree(
    input.root ?? [],
    new Set(input.expanded ?? []),
    new Map(Object.entries(input.children ?? {})),
  );
}

const rowView = (rows: { entry: FileEntry; depth: number }[]) =>
  rows.map(({ entry, depth }) => ({ path: entry.path, depth }));

function runCase(operation: string, input: Input): unknown {
  const s = (key: string) => input[key] as string;
  const o = (key: string) => input[key] as string | undefined;
  const b = (key: string) => input[key] as boolean;
  const n = (key: string) => input[key] as number;
  const file = input.file as (FileReadResult & { binary: boolean }) | undefined;
  switch (operation) {
    case "clampTreeWidth":
      return clampTreeWidth(n("startWidth"), n("startX"), n("clientX"));
    case "isMarkdownPath":
      return isMarkdownPath(s("path"));
    case "joinWorkspacePath":
      return joinWorkspacePath(s("cwd"), s("rel"));
    case "normalizeFilesPath":
      return normalizeFilesPath(s("path"));
    case "sameFilesPath":
      return sameFilesPath(s("a"), s("b"));
    case "openFileAffected":
      return openFileAffected(s("openPath"), input.changed as string[]);
    case "filesChangeEventMatches":
      return filesChangeEventMatches(s("eventCwd"), o("watchedRoot"), s("cwd"));
    case "fileNameOf":
      return fileNameOf(
        o("relativePath") === undefined ? undefined : { relativePath: s("relativePath") },
      );
    case "editableFileContent":
      return editableFileContent(input as never) ?? null;
    case "isFilesDraftDirty":
      return isFilesDraftDirty(b("hasFile"), o("savedContent"), o("draftContent"));
    case "isFilesWatchEcho":
      return isFilesWatchEcho(input.file as never, o("savedContent"));
    case "revealAncestorDirs":
      return revealAncestorDirs(s("relativePath"));
    case "filesOpenDecision":
      return filesOpenDecision(b("dirty"), o("currentPath"), s("targetPath"));
    case "filesSwitchDecision":
      return filesSwitchDecision(b("dirty"), o("currentPath"), s("targetPath"));
    case "filesRevealDecision":
      return filesRevealDecision(b("dirty"), o("currentPath"), s("revealedPath"), b("hasLine"));
    case "flattenFileTree":
      return rowView(treeRows(input));
    case "filterFileRows":
      return rowView(filterFileRows(treeRows(input), s("query")));
    case "fileTreeListState":
      return fileTreeListState(o("cwd"), n("rowCount"), n("visibleCount"));
    case "fileRowPaddingLeft":
      return fileRowPaddingLeft(n("depth"));
    case "fileBreadcrumbModel":
      return fileBreadcrumbModel(o("cwd"), o("relativePath"), s("workspaceFallback"));
    case "fileViewerMode":
      return fileViewerMode(o("cwd"), file, o("error"));
    case "parentFilesPath":
      return parentFilesPath(s("path"));
    default:
      throw new Error(`unknown operation ${operation}`);
  }
}

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: Input; expected: unknown }[];
};

const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../../../../ui-contracts/agent/files-panel.cases.json"), "utf8"),
) as Fixture;

describe("filesPanelModel shared contract", () => {
  it("matches every shared TS/Rust fixture case", () => {
    expect(fixture.version).toBe(1);
    expect(fixture.cases).toHaveLength(111);
    for (const testCase of fixture.cases) {
      expect(runCase(testCase.operation, testCase.input), testCase.name).toEqual(testCase.expected);
    }
  });
});
