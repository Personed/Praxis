// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WorkActivityRow, WorkFold, workActivityStreamCounts } from "./ActivityGroup";
import type { GroupedWorkActivityItem, RunBlockItem, WorkFoldItem } from "./Timeline";

afterEach(cleanup);

const tool = (id: string, name: string, args: unknown, done = true): GroupedWorkActivityItem => ({
  id,
  type: "tool",
  name,
  args,
  output: name === "grep" ? "a.ts:1: x" : "",
  ...(done ? { isComplete: true } : {}),
});

describe("work activity trace", () => {
  it("counts distinct files and searches for the streaming detail", () => {
    expect(
      workActivityStreamCounts([
        tool("1", "read", { path: "a.ts" }),
        tool("2", "read", { path: "a.ts" }),
        tool("3", "edit", { path: "b.ts" }),
        tool("4", "grep", { pattern: "x" }),
        tool("5", "bash", { command: "ls" }),
      ]),
    ).toBe("2 files, 1 search");
    expect(workActivityStreamCounts([tool("1", "bash", { command: "ls" })])).toBe("");
  });

  it("opens a running trace with counts and preserves its nested tool card", () => {
    const run: RunBlockItem = {
      id: "run",
      type: "run",
      runId: "run",
      status: "running",
      startedAt: Date.now(),
    };
    const items: WorkFoldItem[] = [
      {
        id: "g",
        type: "work-activity-group",
        items: [tool("1", "read", { path: "a.ts" }), tool("2", "grep", { pattern: "x" }, false)],
      },
    ];
    render(<WorkFold items={items} run={run} />);
    const group = screen.getByRole("button", { name: /Searching/ });
    expect(group.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("1 file, 1 search")).toBeTruthy();
    expect(screen.getByText("Searching…")).toBeTruthy();
    fireEvent.click(group);
    expect(group.getAttribute("aria-expanded")).toBe("false");
  });

  it("settled group shows the summary label and no streaming detail", () => {
    const run: RunBlockItem = {
      id: "run",
      type: "run",
      runId: "run",
      status: "completed",
      startedAt: 0,
      completedAt: 1000,
    };
    const items: WorkFoldItem[] = [
      {
        id: "g",
        type: "work-activity-group",
        items: [tool("1", "read", { path: "a.ts" }), tool("2", "read", { path: "b.ts" })],
      },
    ];
    render(<WorkFold items={items} run={run} />);
    const group = screen.getByRole("button", { name: /Read 2 files/ });
    expect(screen.getByText("2 steps")).toBeTruthy();
    expect(group.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps thoughts as siblings rather than nesting them inside a work group", () => {
    const run: RunBlockItem = {
      id: "run",
      type: "run",
      runId: "run",
      status: "completed",
      startedAt: 0,
      completedAt: 1000,
    };
    const items: WorkFoldItem[] = [
      {
        id: "g",
        type: "work-activity-group",
        items: [
          {
            id: "thought",
            type: "thought",
            text: "Checked goal",
            startedAt: 0,
            completedAt: 100,
          },
          tool("1", "read", { path: "a.ts" }),
        ],
      },
    ];
    render(<WorkFold items={items} run={run} />);
    const group = screen.getByRole("button", { name: /Read 1 file/ });
    const thought = screen.getByRole("button", { name: /Thought process/ });
    expect(screen.getByText("1 step")).toBeTruthy();
    const groupCollapsible = group.closest('[data-slot="trace-collapsible"]');
    expect(groupCollapsible).toBeTruthy();
    expect(groupCollapsible?.contains(thought)).toBe(false);
    expect(thought.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it("keeps work groups chronological when a thought interrupts tools", () => {
    const run: RunBlockItem = {
      id: "run",
      type: "run",
      runId: "run",
      status: "completed",
      startedAt: 0,
      completedAt: 1000,
    };
    const thought: WorkFoldItem = {
      id: "thought",
      type: "thought",
      text: "Need one more edit",
      startedAt: 0,
      completedAt: 100,
    };
    const items: WorkFoldItem[] = [
      tool("1", "read", { path: "a.ts" }),
      thought,
      tool("2", "edit", { path: "a.ts" }),
    ];
    render(<WorkFold items={items} run={run} />);
    const readGroup = screen.getByRole("button", { name: /Read 1 file/ });
    const editGroup = screen.getByRole("button", { name: /Edited 1 file/ });
    const thoughtButton = screen.getByRole("button", { name: /Thought process/ });
    expect(
      readGroup.compareDocumentPosition(thoughtButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      thoughtButton.compareDocumentPosition(editGroup) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(readGroup.closest('[data-slot="trace-collapsible"]')?.contains(editGroup)).toBe(false);
  });

  it("WorkActivityRow still renders non-search tools through ToolCard", () => {
    render(<WorkActivityRow item={tool("1", "read", { path: "src/a.ts" })} />);
    expect(screen.getByText("src/a.ts")).toBeTruthy();
  });
});
