import { describe, expect, it } from "vitest";
import { projectActivityRunCard } from "./runCardProjection";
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
