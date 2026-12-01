import { describe, expect, it } from "vitest";
import type { ContextSuggestion } from "../../../../shared/contracts";
import {
  buildMentionRows,
  getMentionQuery,
  isMentionMenuOpen,
  type MentionRow,
  moveMentionActiveIndex,
  normalizeMentionActiveIndex,
} from "./mentionMenuModel";

const headerOnly: MentionRow[] = [{ row: "header", id: "header", label: "Files & Folders" }];

function fileResult(index: number): ContextSuggestion {
  return {
    id: `file-${index}`,
    type: "file",
    label: `src/file-${index}.ts`,
    detail: `workspace file ${index}`,
    item: { type: "file", path: `src/file-${index}.ts` },
  };
}

describe("getMentionQuery", () => {
  it("opens for a bare mention", () => {
    expect(getMentionQuery("@")).toEqual({ start: 0, query: "" });
  });

  it("opens for mention tokens after existing text", () => {
    expect(getMentionQuery("use @src/app.tsx")).toEqual({ start: 4, query: "src/app.tsx" });
  });

  it("does not open inside an email-like token", () => {
    expect(getMentionQuery("mail dev@example.com")).toBeUndefined();
  });
});

describe("isMentionMenuOpen", () => {
  it("keeps a category menu open while results are loading", () => {
    expect(isMentionMenuOpen(true, "file", headerOnly)).toBe(true);
  });

  it("keeps the root menu closed when nothing is selectable", () => {
    expect(isMentionMenuOpen(true, "root", headerOnly)).toBe(false);
  });
});

describe("buildMentionRows", () => {
  it("builds the root menu with direct entries, inline files, and categories", () => {
    const rows = buildMentionRows({
      view: "root",
      query: "",
      results: [fileResult(1), fileResult(2), fileResult(3), fileResult(4)],
      expanded: false,
      workspaceId: "ws-1",
    });

    expect(rows.map((row) => row.id)).toEqual([
      "branch",
      "browser",
      "file-1",
      "file-2",
      "file-3",
      "nav:file",
      "nav:past-chat",
      "nav:terminal",
    ]);
    expect(rows[1]).toMatchObject({ item: { type: "browser", workspaceId: "ws-1" } });
  });

  it("builds terminal category rows", () => {
    const rows = buildMentionRows({
      view: "terminal",
      query: "",
      results: [
        {
          id: "terminal:term-1",
          type: "terminal",
          label: "npm run dev",
          detail: "agent · running",
          item: { type: "terminal", terminalId: "term-1" },
        },
      ],
      expanded: false,
      workspaceId: "ws-1",
    });

    expect(rows.map((row) => row.id)).toEqual(["header", "terminal:term-1"]);
    expect(rows[0]).toMatchObject({ label: "Terminals" });
    expect(rows[1]).toMatchObject({ item: { type: "terminal", terminalId: "term-1" } });
  });

  it("paginates category rows until expanded", () => {
    const input = {
      view: "file" as const,
      query: "",
      results: [fileResult(1), fileResult(2), fileResult(3), fileResult(4), fileResult(5)],
      workspaceId: undefined,
    };

    expect(buildMentionRows({ ...input, expanded: false }).map((row) => row.id)).toEqual([
      "header",
      "file-1",
      "file-2",
      "file-3",
      "more",
    ]);
    expect(buildMentionRows({ ...input, expanded: true }).map((row) => row.id)).toEqual([
      "header",
      "file-1",
      "file-2",
      "file-3",
      "file-4",
      "file-5",
    ]);
  });
});

describe("mention keyboard navigation", () => {
  const rows = buildMentionRows({
    view: "file",
    query: "",
    results: [fileResult(1), fileResult(2)],
    expanded: false,
    workspaceId: undefined,
  });

  it("moves the highlight away from headers", () => {
    expect(normalizeMentionActiveIndex(rows, 0)).toBe(1);
  });

  it("wraps cyclically through selectable rows", () => {
    expect(moveMentionActiveIndex(rows, 1, -1)).toBe(2);
    expect(moveMentionActiveIndex(rows, 2, 1)).toBe(1);
  });
});
