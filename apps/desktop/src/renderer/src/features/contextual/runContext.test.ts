import { describe, expect, it } from "vitest";
import { parseLayout } from "../../../../shared/contextual-ui";
import type { AgentEvent, WorkingChangeStats } from "../../../../shared/contracts";
import { selectModules } from "./modulePreferences";
import { localPath, runContext, testSummary } from "./runContext";

const file = { path: "src/a.test.ts", added: 3, removed: 1, binary: false, untracked: false };
const changes: WorkingChangeStats = {
  files: [file],
  added: 3,
  removed: 1,
  fileCount: 1,
  truncated: false,
};
const info = { sessionId: "session", runId: "run" };
const call = { ...info, toolCallId: "call" };
const tool: AgentEvent = {
  type: "tool.started",
  ...call,
  toolName: "bash",
  args: { command: "npm test -- a" },
};
const output: AgentEvent = {
  type: "tool.output",
  sessionId: info.sessionId,
  toolCallId: "call",
  output: "FAIL src/a.test.ts:48:1\nTests  1 failed | 3 passed",
};
const ended: AgentEvent = { type: "tool.ended", ...call, isError: true };
const complete: AgentEvent = { type: "run.completed", ...info, changes };
const events: AgentEvent[] = [
  { type: "run.started", ...info, delivery: "normal" },
  tool,
  output,
  ended,
  complete,
];
function read(list: AgentEvent[]) {
  return runContext(
    list.map((event) => ({ event })),
    info.sessionId,
  );
}

describe("host-owned layouts", () => {
  const layout = { version: 1, surface: "chat", blocks: ["tests", "changes"] };
  it("preserves the model order only for a known surface and strict layout", () => {
    expect(parseLayout("chat", layout)).toEqual(layout);
    for (const bad of [
      { version: 2 },
      { surface: "files" },
      { html: "<svg/>" },
      { blocks: [] },
      { blocks: ["tests", "tests"] },
      { blocks: ["tests", "plan", "changes"] },
      { blocks: ["exit"] },
      { blocks: [{ id: "tests", path: "file" }] },
    ]) {
      expect(parseLayout("chat", { ...layout, ...bad })).toBeUndefined();
    }
    expect(parseLayout("git", { version: 1, surface: "git", blocks: ["review"] })).toBeDefined();
  });
  it("applies pins, hidden choices and real availability before layout hints", () => {
    const available = [{ id: "tests" }, { id: "changes" }, { id: "plan" }] as const;
    expect(selectModules(available, { hidden: [], pinned: "plan" }, ["changes", "tests"])).toEqual([
      { id: "plan" },
      { id: "changes" },
    ]);
    expect(selectModules(available, { hidden: ["tests"] }, ["tests"])).toEqual([
      { id: "changes" },
      { id: "plan" },
    ]);
    expect(selectModules([], { hidden: [], pinned: "tests" }, ["tests"])).toEqual([]);
  });
});

describe("run context", () => {
  it("links an exact relative changed path to an actual line in the latest test output", () => {
    expect(read(events)).toEqual({
      runId: "run",
      changes,
      tests: { failed: 1, passed: 3, location: { path: file.path, line: 48 } },
    });
    expect(
      read([
        tool,
        { ...output, output: "Tests  1 fai" },
        { ...output, output: "led | 3 passed" },
        ended,
        complete,
      ])?.tests,
    ).toEqual({ failed: 1, passed: 3 });
    expect(testSummary("\u001b[31mTests:\u001b[0m 2 failed, 3 passed, 5 total")).toEqual({
      failed: 2,
      passed: 3,
    });
    expect(testSummary("=== 4 passed in 0.1s ===")).toEqual({ failed: 0, passed: 4 });
  });
  it("does not leak into a new, cancelled, switched or restored turn", () => {
    expect(
      read([...events, { type: "run.started", ...info, runId: "new", delivery: "normal" }]),
    ).toBeUndefined();
    expect(read([...events, { type: "run.cancelled", ...info }])).toBeUndefined();
    expect(
      read([...events, { type: "session.branch_changed", sessionId: "session", branch: "new" }]),
    ).toBeUndefined();
    expect(
      read([...events, { type: "checkpoint.restored", sessionId: "session", checkpointId: "a" }]),
    ).toBeUndefined();
    expect(read([...events, { ...complete, runId: "other" }])?.tests).toBeUndefined();
    expect(
      read([tool, { ...output, sessionId: "elsewhere" }, ended, complete])?.tests,
    ).toBeUndefined();
    expect(read([tool, output, { ...ended, runId: "elsewhere" }, complete])?.tests).toBeUndefined();
    expect(
      read([
        tool,
        output,
        ended,
        { ...tool, toolCallId: "retry" },
        { ...ended, toolCallId: "retry" },
        complete,
      ])?.tests,
    ).toBeUndefined();
  });
  it("does not treat arbitrary commands, text, aborted tools or unlinked output as test evidence", () => {
    expect(
      read([{ ...tool, args: { command: "echo npm test" } }, output, ended, complete])?.tests,
    ).toBeUndefined();
    expect(read([tool, output, { ...ended, aborted: true }, complete])?.tests).toBeUndefined();
    expect(
      read([tool, { ...output, toolCallId: "other" }, ended, complete])?.tests,
    ).toBeUndefined();
    expect(testSummary(`2 failed\n${"x".repeat(20_000)}`)).toBeUndefined();
  });
  it("keeps unsafe, binary and unrelated paths out of links", () => {
    for (const path of [
      "../a",
      "/a",
      "C:/a",
      "a\\b",
      "./a",
      "a/../b",
      "a//b",
      "a\u0000b",
      "b\u202ec",
    ])
      expect(localPath(path)).toBe(false);
    for (const path of ["../src/a.test.ts", "/src/a.test.ts", "unrelated.ts", "src/a.test.ts:0"])
      expect(testSummary(`FAIL ${path}:100\nTests 1 failed`, changes)?.location).toBeUndefined();
    expect(
      testSummary(output.output, { ...changes, files: [{ ...file, binary: true }] })?.location,
    ).toBeUndefined();
  });
});
