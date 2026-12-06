import type { BrowserWindow as BrowserWindowType } from "electron";
import { describe, expect, it } from "vitest";
import type { ReviewExecutionScope } from "../agent/review-execution-store";
import { ReviewHiddenControlError } from "./review-hidden-control-error";
import {
  createReviewRunHiddenViewDriver,
  createReviewRunHiddenViewScenarioDriver,
  type hiddenViewDriverStates,
  ReviewRunHiddenViewDriver,
} from "./review-hidden-view-driver";
import type { ReviewRunBrowserRunner, ReviewRunBrowserStep } from "./review-run-browser-runner";

const scope: ReviewExecutionScope = {
  runId: "review-run-driver",
  originSessionId: "origin-session",
  originAgentRunId: "origin-agent-run",
  sourceSnapshotId: "source-snapshot",
  sessionScope: "session-scope",
};

function execution(alternateConversationId = "conversation-alt") {
  return {
    scope,
    attemptId: "attempt-driver",
    conversationId: "conversation-original",
    captureRoot: "capture-root",
    runtime: {
      installationId: "installation",
      compatibleProfileKey: "hidden-view-linux-x64",
      platform: "linux-x64",
      ownership: "managed",
    } as const,
    window: {} as BrowserWindowType,
    initialBounds: { x: 0, y: 0, width: 800, height: 600 },
    alternateConversationId,
    tracePathForScenario: (hiddenState: string) => `traces/${hiddenState}.jsonl`,
  };
}

function plan(hiddenState: (typeof hiddenViewDriverStates)[number]) {
  return {
    hiddenState,
    fixtureUrl: "http://127.0.0.1/fixture/",
    transitionControl: "transition",
    restoreControl: "restore",
  } as const;
}

function runnerHarness(result = { captureDirectory: "capture-dir" }) {
  const calls: Array<{
    steps: ReviewRunBrowserStep[];
    controlTab?: boolean;
    hiddenView?: { hiddenState: string; tracePath: string };
    onStep?: (step: ReviewRunBrowserStep) => void;
  }> = [];
  const runner = {
    run: async (input: (typeof calls)[number]) => {
      calls.push(input);
      return { ...result, tabId: "tab", captureSessionId: "capture" };
    },
  } as unknown as ReviewRunBrowserRunner;
  return { calls, runner };
}

describe("ReviewRunHiddenViewDriver", () => {
  it("creates a fresh scenario execution for each orchestrator scenario", async () => {
    const executions: string[] = [];
    const { runner } = runnerHarness();
    const driver = createReviewRunHiddenViewScenarioDriver({
      artifactRoot: "artifact-root",
      runnerFactory: () => runner,
      executionForScenario: (hiddenState) => {
        executions.push(hiddenState);
        return { ...execution(), attemptId: `attempt-${hiddenState}` };
      },
    });

    await driver.runScenario(plan("window_hidden"));
    await driver.runScenario(plan("window_minimized"));

    expect(executions).toEqual(["window_hidden", "window_minimized"]);
  });

  it("composes the orchestrator-facing driver with the productive runner boundary", () => {
    const { runner } = runnerHarness();
    const driver = createReviewRunHiddenViewDriver({
      artifactRoot: "artifact-root",
      driverExecution: execution(),
      runnerFactory: () => runner,
    });
    expect(driver).toBeInstanceOf(ReviewRunHiddenViewDriver);
  });

  it.each([
    ["tab_deselected", "deselectTab", "reselectTab", true],
    ["panel_suppressed_by_overlay", "suppressPanelWithOverlay", "removePanelOverlay", false],
    ["window_minimized", "minimizeWindow", "restoreWindow", false],
    ["window_hidden", "hideWindow", "showWindow", false],
    ["native_set_visible_false", "hide", "show", false],
    ["conversation_switched", "switchConversation", "resumeConversation", false],
  ] as const)("uses factual controls for %s through the productive runner", async (hiddenState, induce, restore, controlTab) => {
    const { calls, runner } = runnerHarness();
    const driver = new ReviewRunHiddenViewDriver(runner, execution());

    await expect(driver.runScenario(plan(hiddenState))).resolves.toEqual({
      captureDir: "capture-dir",
      tracePath: `traces/${hiddenState}.jsonl`,
      runId: scope.runId,
      attemptId: execution().attemptId,
      captureSessionId: "capture",
    });

    const input = calls[0];
    expect(input?.controlTab).toBe(controlTab);
    expect(input?.hiddenView).toEqual({
      hiddenState,
      tracePath: `traces/${hiddenState}.jsonl`,
    });
    expect(input?.steps.map((step) => step.type)).toEqual([
      "navigate",
      "setFrameMarker",
      "checkpoint",
      "setFrameMarker",
      induce,
      "checkpoint",
      restore,
      "setFrameMarker",
      "checkpoint",
    ]);
    expect(input?.steps[2]).toMatchObject({ kind: "beforeHidden", frameMarker: 10 });
    expect(input?.steps[5]).toMatchObject({ kind: "duringHidden", frameMarker: 40 });
    expect(input?.steps[8]).toMatchObject({ kind: "afterHidden", frameMarker: 70 });
  });

  it("requires a real alternate conversation for conversation_switched", async () => {
    const { runner } = runnerHarness();
    const driver = new ReviewRunHiddenViewDriver(runner, execution(""));
    await expect(driver.runScenario(plan("conversation_switched"))).rejects.toMatchObject({
      classification: "infrastructure_inconclusive",
    });
  });

  it("exposes proofOutcome in the orchestrator contract vocabulary", async () => {
    const runner = {
      run: async () => {
        throw new Error("artifact import failed");
      },
    } as unknown as ReviewRunBrowserRunner;
    const driver = new ReviewRunHiddenViewDriver(runner, execution());
    const failure = await driver.runScenario(plan("window_hidden")).catch((error) => error);
    expect(failure).toMatchObject({
      classification: "infrastructure_inconclusive",
      proofOutcome: "infrastructure_inconclusive",
    });
  });

  it("preserves infrastructure_inconclusive control failures", async () => {
    const failure = new ReviewHiddenControlError(
      "window hide was not factually confirmed",
      "infrastructure_inconclusive",
    );
    const runner = {
      run: async () => {
        throw failure;
      },
    } as unknown as ReviewRunBrowserRunner;
    const driver = new ReviewRunHiddenViewDriver(runner, execution());
    await expect(driver.runScenario(plan("window_hidden"))).rejects.toBe(failure);
  });

  it("classifies failures before the hidden transition as infrastructure_inconclusive", async () => {
    const runner = {
      run: async () => {
        throw new Error("navigation failed");
      },
    } as unknown as ReviewRunBrowserRunner;
    const driver = new ReviewRunHiddenViewDriver(runner, execution());
    await expect(driver.runScenario(plan("window_minimized"))).rejects.toMatchObject({
      classification: "infrastructure_inconclusive",
    });
  });

  it("classifies capture/artifact failures after factual transition confirmation as proof_failed", async () => {
    const runner = {
      run: async (input: {
        steps: ReviewRunBrowserStep[];
        onStep?: (step: ReviewRunBrowserStep) => void;
      }) => {
        for (const step of input.steps.slice(0, 6)) input.onStep?.(step);
        throw new Error("artifact import failed");
      },
    } as unknown as ReviewRunBrowserRunner;
    const driver = new ReviewRunHiddenViewDriver(runner, execution());
    await expect(driver.runScenario(plan("native_set_visible_false"))).rejects.toMatchObject({
      classification: "proof_failed",
    });
  });
});
