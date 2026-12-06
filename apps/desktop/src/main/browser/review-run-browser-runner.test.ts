import type { BrowserWindow as BrowserWindowType } from "electron";
import { describe, expect, it } from "vitest";
import type { ReviewExecutionScope } from "../agent/review-execution-store";
import type { ReviewExecutionStatus, ReviewLifecycleChange } from "../agent/review-ledger-store";
import { ReviewRunHiddenViewRawFinalizer } from "./review-hidden-view-raw-finalizer";
import { ReviewRunBrowserRunner } from "./review-run-browser-runner";

const scope: ReviewExecutionScope = {
  runId: "review-run-1",
  originSessionId: "origin-session-1",
  originAgentRunId: "origin-agent-run-1",
  sourceSnapshotId: "source-snapshot-1",
  sessionScope: "session-scope-1",
};

const runtime = {
  installationId: "installation-1",
  compatibleProfileKey: "hidden-view-linux-x64",
  platform: "linux-x64",
  ownership: "managed",
} as const;

function harness() {
  const events: string[] = [];
  let lifecycleSequence = 1;
  let executionStatus: ReviewExecutionStatus = "running";
  const lifecycle = {
    getRun: () => ({ executionStatus, lifecycleSequence, workspaceId: "workspace-1" }),
    transition: (
      _scope: ReviewExecutionScope,
      input: { afterSequence: number; change: ReviewLifecycleChange },
    ) => {
      expect(input.afterSequence).toBe(lifecycleSequence);
      events.push(`transition:${input.change.type}`);
      lifecycleSequence += 1;
      if (input.change.type === "execution_settled") executionStatus = "collecting";
      if (input.change.type === "collection_completed") executionStatus = "completed";
      if (input.change.type.endsWith("failed")) executionStatus = "failed";
    },
  };
  const beginInputs: unknown[] = [];
  const coordinator = {
    begin: async (input: unknown) => {
      beginInputs.push(input);
      events.push("begin");
      return { captureSessionId: "capture-1", captureDirectory: "capture-dir" };
    },
    complete: async () => {
      events.push("complete");
      return {
        captureDirectory: "capture-dir",
        packageResult: { evidencePackage: true },
        artifactReferences: ["video", "trace"],
      };
    },
    cancel: async () => {
      events.push("cancel");
    },
  };
  const deps = {
    lifecycle,
    coordinator,
    createTab: () => {
      events.push("createTab");
      return { id: "tab-1" };
    },
    navigate: async () => {
      events.push("navigate");
    },
    hideTab: () => {
      events.push("hide");
    },
    showTab: () => {
      events.push("show");
    },
    closeTab: () => {
      events.push("close");
    },
    checkpoint: () => {
      events.push("checkpoint");
    },
  };
  return { beginInputs, events, coordinator, deps, runner: new ReviewRunBrowserRunner(deps) };
}

const input = {
  scope,
  attemptId: "attempt-1",
  conversationId: "conversation-1",
  captureRoot: "capture-root",
  runtime,
  steps: [],
};

describe("ReviewRunBrowserRunner", () => {
  it("starts capture before browser mutation and finalizes imports before collection completion", async () => {
    const { events, runner } = harness();
    const result = await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [
        { type: "checkpoint", kind: "beforeHidden", frameMarker: 1 },
        { type: "navigate", url: "https://example.test/start" },
        { type: "hide" },
        { type: "checkpoint", kind: "duringHidden", frameMarker: 2 },
        { type: "show", bounds: { x: 0, y: 0, width: 800, height: 600 } },
        { type: "checkpoint", kind: "afterHidden", frameMarker: 3 },
      ],
    });

    expect(result).toMatchObject({
      tabId: "tab-1",
      captureSessionId: "capture-1",
      captureDirectory: "capture-dir",
      packageResult: { evidencePackage: true },
      artifactReferences: ["video", "trace"],
    });
    expect(events).toEqual([
      "createTab",
      "show",
      "begin",
      "checkpoint",
      "navigate",
      "hide",
      "checkpoint",
      "show",
      "checkpoint",
      "complete",
      "transition:execution_settled",
      "close",
      "transition:collection_completed",
    ]);
  });

  it("cancels capture and records infrastructure failure when a browser step fails", async () => {
    const { deps, events, runner } = harness();
    deps.navigate = async () => {
      events.push("navigate");
      throw new Error("navigation failed");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "navigate", url: "https://example.test" }],
      }),
    ).rejects.toThrow("navigation failed");
    expect(events).toEqual([
      "createTab",
      "show",
      "begin",
      "navigate",
      "cancel",
      "transition:execution_infrastructure_failed",
      "close",
    ]);
  });

  it("does not cancel again when completion already owned capture settlement", async () => {
    const { coordinator, events, runner } = harness();
    coordinator.complete = async () => {
      events.push("complete");
      throw new Error("import failed");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      }),
    ).rejects.toThrow("import failed");
    expect(events).toEqual([
      "createTab",
      "show",
      "begin",
      "complete",
      "transition:execution_infrastructure_failed",
      "close",
    ]);
    expect(events).not.toContain("cancel");
  });

  it("closes the created tab and records infrastructure failure when capture cannot begin", async () => {
    const { coordinator, events, runner } = harness();
    coordinator.begin = async () => {
      events.push("begin");
      throw new Error("runtime not ready");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      }),
    ).rejects.toThrow("runtime not ready");
    expect(events).toEqual([
      "createTab",
      "show",
      "begin",
      "transition:execution_infrastructure_failed",
      "close",
    ]);
    expect(events).not.toContain("navigate");
    expect(events).not.toContain("cancel");
  });
  it("links the raw hidden-view finalizer when measured hidden-view input is supplied", async () => {
    const { beginInputs, runner } = harness();
    const tracePath = "/tmp/trace.jsonl";

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      hiddenView: {
        hiddenState: "window_minimized",
        tracePath,
      },
    });

    expect(beginInputs[0]).toMatchObject({
      finalizer: expect.any(Object),
    });
    expect((beginInputs[0] as { finalizer?: object }).finalizer).toBeInstanceOf(
      ReviewRunHiddenViewRawFinalizer,
    );
  });

  it("refuses a non-running ReviewRun before creating browser resources", async () => {
    const { deps, events, runner } = harness();
    deps.lifecycle.getRun = () => ({
      executionStatus: "queued",
      lifecycleSequence: 1,
      workspaceId: "workspace-1",
    });

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      }),
    ).rejects.toThrow("requires a running ReviewRun");
    expect(events).toEqual([]);
  });
});
