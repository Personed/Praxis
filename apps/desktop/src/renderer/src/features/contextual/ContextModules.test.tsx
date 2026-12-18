// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { domMax, LazyMotion } from "motion/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, WorkingChangeStats } from "../../../../shared/contracts";
import { ContextModules } from "./ContextModules";
import { RunModules } from "./RunModules";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function cards(scope: string) {
  return (
    <LazyMotion features={domMax}>
      <ContextModules
        surface="chat"
        scope={scope}
        items={[
          { id: "tests", icon: null, title: "Tests", source: "stdout", body: "output" },
          { id: "changes", icon: null, title: "Changes", source: "Git", body: "private.ts" },
        ]}
      />
    </LazyMotion>
  );
}

const stats: WorkingChangeStats = {
  fileCount: 1,
  added: 1,
  removed: 0,
  truncated: false,
  files: [{ path: "src/auth.test.ts", added: 1, removed: 0, binary: false, untracked: false }],
};
function run(revision?: string) {
  const onOpenFile = vi.fn();
  const onReview = vi.fn();
  const info = { sessionId: "s", runId: "r", toolCallId: "test" };
  const events: AgentEvent[] = [
    { type: "run.started", ...info, delivery: "normal" },
    { type: "tool.started", ...info, toolName: "bash", args: { command: "npx vitest run" } },
    {
      type: "tool.output",
      ...info,
      output: "3 passed, 1 failed\nFAIL src/auth.test.ts:34\nprivate output",
    },
    { type: "tool.ended", ...info, isError: true },
    ...(revision
      ? [
          {
            type: "harness.task_state",
            sessionId: "s",
            runId: "r",
            state: {
              version: 1,
              sessionId: "s",
              runId: "r",
              workspaceId: "a",
              goalMessageId: "m",
              classification: {
                taskType: "implementation",
                complexity: "simple",
                risk: "low",
                confidence: "high",
                reasons: [],
              },
              phase: "terminal",
              verificationStatus: "failed",
              criteria: [],
              constraintRefs: [],
              openQuestionRefs: [],
              todoIds: [],
              hypothesisRefs: [],
              evidenceRefs: [],
              revision,
              updatedAt: "2026-12-18T12:00:00Z",
            },
          } satisfies AgentEvent,
        ]
      : []),
    { type: "run.completed", ...info, changes: stats },
  ];
  const rendered = render(
    <LazyMotion features={domMax}>
      <RunModules
        scope="a"
        sessionId="s"
        plan={undefined}
        layout={{ version: 1, surface: "chat", blocks: ["changes", "tests"] }}
        events={events.map((event) => ({ event }))}
        onOpenPlan={undefined}
        onOpenFile={onOpenFile}
        onReview={onReview}
      />
    </LazyMotion>,
  );
  return { onOpenFile, onReview, ...rendered };
}

describe("contextual modules", () => {
  it("stores only preferences, keyed by project, and allows restoring hidden modules", async () => {
    const { rerender, container } = render(cards("one"));
    fireEvent.click(screen.getByRole("button", { name: "Pin · Changes" }));
    expect(
      container.querySelector("[data-context-module]")?.getAttribute("data-context-module"),
    ).toBe("changes");
    fireEvent.click(screen.getByRole("button", { name: "Hide · Tests" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Tests" })).toBeNull());
    expect(JSON.parse(localStorage.getItem("praxis.modules.v1.chat.one") ?? "null")).toEqual({
      hidden: ["tests"],
      pinned: "changes",
    });
    rerender(cards("two"));
    expect(screen.getByRole("region", { name: "Tests" })).toBeTruthy();
    rerender(cards("one"));
    expect(screen.queryByRole("region", { name: "Tests" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restore modules" }));
    expect(screen.getByRole("region", { name: "Tests" })).toBeTruthy();
  });
  it("survives malformed persisted settings", () => {
    localStorage.setItem("praxis.modules.v1.chat.one", "{");
    render(cards("one"));
    expect(screen.getByRole("region", { name: "Tests" })).toBeTruthy();
  });
  it("renders only derived facts in the suggested order and navigates on explicit click", async () => {
    const sessionStats = vi.fn().mockResolvedValue(stats);
    vi.stubGlobal("modus", { diff: { sessionStats } });
    const { container, onOpenFile, onReview } = run();
    expect(
      container.querySelector("[data-context-module]")?.getAttribute("data-context-module"),
    ).toBe("changes");
    expect(container.textContent).not.toContain("private output");
    expect(sessionStats).not.toHaveBeenCalled();
    expect(onReview).not.toHaveBeenCalled();
    expect(onOpenFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Review in Git" }));
    expect(onReview).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "src/auth.test.ts:34" }));
    await waitFor(() => expect(onOpenFile).toHaveBeenCalledWith("src/auth.test.ts", 34));
  });
  it("uses the run revision when the session also includes earlier edits", async () => {
    const runWorkspaceRevision = vi.fn().mockResolvedValue("same");
    vi.stubGlobal("modus", { agent: { runWorkspaceRevision } });
    const { onOpenFile } = run("same");
    fireEvent.click(screen.getByRole("button", { name: "src/auth.test.ts:34" }));
    await waitFor(() => expect(onOpenFile).toHaveBeenCalledWith("src/auth.test.ts", 34));
  });
  it("rejects stale revisions even when line counts match", async () => {
    const runWorkspaceRevision = vi.fn().mockResolvedValue("current");
    vi.stubGlobal("modus", {
      diff: { sessionStats: async () => stats },
      agent: { runWorkspaceRevision },
    });
    const { onOpenFile } = run("old");
    fireEvent.click(screen.getByRole("button", { name: "src/auth.test.ts:34" }));
    await screen.findByText("Could not confirm the file version.");
    expect(runWorkspaceRevision).toHaveBeenCalledWith({ sessionId: "s", runId: "r" });
    expect(onOpenFile).not.toHaveBeenCalled();
  });
  it("keeps the result but disables navigation if a path changed", async () => {
    vi.stubGlobal("modus", { diff: { sessionStats: async () => ({ ...stats, files: [] }) } });
    const { onOpenFile } = run();
    const button = screen.getByRole("button", { name: "src/auth.test.ts:34" });
    fireEvent.click(button);
    await screen.findByText("Could not confirm the file version.");
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("1 failed")).toBeTruthy();
    expect(onOpenFile).not.toHaveBeenCalled();
  });
});
