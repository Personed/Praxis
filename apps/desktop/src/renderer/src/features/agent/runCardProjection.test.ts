import { describe, expect, it } from "vitest";
import { projectActivityRunCard, projectTodosRunCard } from "./runCardProjection";
import type { TimelineBlock, WorkFoldBlockItem } from "./Timeline";

function fold(
  items: WorkFoldBlockItem["items"],
  status: WorkFoldBlockItem["run"]["status"],
): TimelineBlock {
  return {
    id: `fold-${status}`,
    type: "work-fold",
    run: {
      id: `run-${status}`,
      type: "run",
      runId: `run-${status}`,
      status,
      startedAt: 1_000,
    },
    items,
  };
}

describe("projectActivityRunCard", () => {
  it("projects concrete work items from the active run", () => {
    const projection = projectActivityRunCard(
      [
        fold(
          [
            {
              id: "tool-done",
              type: "tool",
              name: "read",
              args: { path: "/repo/a.ts" },
              output: "",
              isComplete: true,
            },
            {
              id: "tool-running",
              type: "tool",
              name: "bash",
              args: { command: "npm test" },
              output: "",
              isComplete: false,
            },
          ],
          "running",
        ),
      ],
      4_000,
    );

    expect(projection).toMatchObject({
      current: "tool-running",
      elapsed: 3,
      startedAt: 1_000,
    });
    expect(projection?.steps.map((step) => [step.id, step.state, step.title])).toEqual([
      ["tool-done", "done", "Read /repo/a.ts"],
      ["tool-running", "running", "Running npm test"],
    ]);
  });

  it("keeps only the first running item current", () => {
    const projection = projectActivityRunCard(
      [
        fold(
          [
            { id: "a", type: "thought", text: "", streaming: true },
            { id: "b", type: "thought", text: "", streaming: true },
          ],
          "running",
        ),
      ],
      2_000,
    );

    expect(projection?.current).toBe("a");
    expect(projection?.steps.map((step) => step.state)).toEqual(["running", "pending"]);
  });

  it("returns null for settled runs and for active runs without visible work", () => {
    expect(
      projectActivityRunCard(
        [fold([{ id: "a", type: "thought", text: "", streaming: true }], "completed")],
        2_000,
      ),
    ).toBeNull();
    expect(projectActivityRunCard([fold([], "running")], 2_000)).toBeNull();
  });
});

describe("projectTodosRunCard", () => {
  const todo = (
    id: string,
    status: "pending" | "in_progress" | "completed" | "cancelled" | "blocked",
  ) => ({
    id,
    content: `Task ${id}`,
    status,
  });

  it("projects checklist items as compact run steps with the active item current", () => {
    const projection = projectTodosRunCard(
      [todo("a", "completed"), todo("b", "in_progress"), todo("c", "pending")],
      false,
    );

    expect(projection).toMatchObject({
      current: "b",
      result: "1 of 3 done",
      status: "running",
    });
    expect(projection.steps.map((step) => [step.id, step.state, step.title])).toEqual([
      ["a", "done", "Task a"],
      ["b", "running", "Task b"],
      ["c", "pending", "Task c"],
    ]);
  });

  it("keeps an unfinished checklist visible as paused when no item is active", () => {
    const projection = projectTodosRunCard([todo("a", "completed"), todo("b", "pending")], false);

    expect(projection.status).toBe("paused");
    expect(projection.current).toBe("b");
  });

  it("keeps blocked items non-terminal and preserves their reason", () => {
    const blockedTodo = { ...todo("b", "blocked"), blockedReason: "Need user input" };
    const projection = projectTodosRunCard([todo("a", "cancelled"), blockedTodo], true);

    expect(projection.status).toBe("running");
    expect(projection.current).toBe("b");
    expect(projection.steps.map((step) => [step.state, step.title])).toEqual([
      ["skipped", "Task a"],
      ["blocked", "Task b — blocked: Need user input"],
    ]);
  });

  it("prioritizes a blocked item over pending work when nothing is active", () => {
    const projection = projectTodosRunCard([todo("a", "pending"), todo("b", "blocked")], false);

    expect(projection.status).toBe("paused");
    expect(projection.current).toBe("b");
  });
});
