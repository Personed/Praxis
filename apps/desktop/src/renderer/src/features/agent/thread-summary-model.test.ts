import { describe, expect, it } from "vitest";
import { attachTurnActions, groupTurnWork, type TimelineBlock } from "./Timeline";
import { threadSummaryForLatestTurn } from "./thread-summary-model";

function turn(answer: string): TimelineBlock {
  return {
    id: "fold-run-1",
    type: "work-fold",
    run: {
      id: "run-1",
      type: "run",
      runId: "run-1",
      status: "completed",
      startedAt: 1,
      completedAt: 2,
      answer,
    },
    items: [
      {
        id: "assistant-1",
        type: "message",
        role: "assistant",
        content: answer,
        runId: "run-1",
        createdAt: 2,
      },
      {
        id: "tool-1",
        type: "tool",
        name: "write_file",
        args: { path: "src/example.ts" },
        output: "",
        isComplete: true,
      },
    ],
  };
}

describe("threadSummaryForLatestTurn", () => {
  it("extracts summary, decisions, questions, files, and the assistant jump target", () => {
    const result = threadSummaryForLatestTurn([
      turn(
        "- Implemented the new sidebar search.\n- Chose the existing Praxis glass tokens for the surface.\n- Should the summary stay pinned?\n",
      ),
    ]);

    expect(result?.runId).toBe("run-1");
    expect(result?.messageId).toBe("assistant-1");
    expect(result?.summary.map((point) => point.text)).toEqual([
      "Implemented the new sidebar search",
    ]);
    expect(result?.decisions.map((point) => point.text)).toEqual([
      "Chose the existing Praxis glass tokens for the surface.",
    ]);
    expect(result?.questions.map((point) => point.text)).toEqual([
      "Should the summary stay pinned?",
    ]);
    expect(result?.files).toEqual([{ path: "src/example.ts", status: "modified" }]);
  });

  it("ignores unfinished turns and empty answers", () => {
    const empty = turn("   ");
    expect(threadSummaryForLatestTurn([empty])).toBeUndefined();
    if (empty.type === "work-fold") empty.run.status = "running";
    expect(threadSummaryForLatestTurn([empty])).toBeUndefined();
  });

  it("uses the settled final assistant id even when that message renders outside the work fold", () => {
    const blocks = groupTurnWork(
      attachTurnActions([
        {
          id: "run-1",
          type: "run",
          runId: "run-1",
          status: "completed",
          startedAt: 1,
          completedAt: 4,
        },
        {
          id: "tool-1",
          type: "tool",
          name: "write_file",
          args: { path: "src/example.ts" },
          output: "",
          isComplete: true,
        },
        {
          id: "answer-final",
          type: "message",
          role: "assistant",
          content: "Implemented the requested summary.",
          runId: "run-1",
          createdAt: 4,
        },
      ]),
    );

    expect(blocks[0]?.type).toBe("work-fold");
    expect(blocks[1]?.type).toBe("message");
    const result = threadSummaryForLatestTurn(blocks);
    expect(result?.messageId).toBe("answer-final");
    expect(result?.summary[0]?.messageId).toBe("answer-final");
  });
});
