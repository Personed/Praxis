import {
  infrastructureInconclusive,
  ReviewHiddenControlError,
} from "./review-hidden-control-error";
import {
  createReviewRunBrowserRunner,
  type ReviewRunBrowserRunner,
  type ReviewRunBrowserStep,
} from "./review-run-browser-runner";

export const hiddenViewDriverStates = [
  "tab_deselected",
  "panel_suppressed_by_overlay",
  "window_minimized",
  "window_hidden",
  "native_set_visible_false",
  "conversation_switched",
] as const;

export type HiddenViewDriverState = (typeof hiddenViewDriverStates)[number];

export type HiddenViewScenarioPlan = Readonly<{
  hiddenState: HiddenViewDriverState;
  fixtureUrl: string;
  transitionControl: string;
  restoreControl: string;
}>;

type RunnerRunInput = Parameters<ReviewRunBrowserRunner["run"]>[0];
export type ReviewRunHiddenViewDriverExecution = Omit<
  RunnerRunInput,
  "steps" | "hiddenView" | "controlTab" | "onStep"
> & {
  alternateConversationId?: string;
  tracePathForScenario(hiddenState: HiddenViewDriverState): string;
  frameMarkers?: { beforeHidden: number; duringHidden: number; afterHidden: number };
};

function hiddenSteps(state: HiddenViewDriverState, execution: ReviewRunHiddenViewDriverExecution) {
  const bounds = execution.initialBounds;
  switch (state) {
    case "tab_deselected":
      return {
        induce: [{ type: "deselectTab" } satisfies ReviewRunBrowserStep],
        restore: [{ type: "reselectTab" } satisfies ReviewRunBrowserStep],
        controlTab: true,
      };
    case "panel_suppressed_by_overlay":
      return {
        induce: [
          {
            type: "suppressPanelWithOverlay",
            controlId: `review-hidden-${execution.attemptId}`,
          } satisfies ReviewRunBrowserStep,
        ],
        restore: [
          {
            type: "removePanelOverlay",
            controlId: `review-hidden-${execution.attemptId}`,
          } satisfies ReviewRunBrowserStep,
        ],
        controlTab: false,
      };
    case "window_minimized":
      return {
        induce: [{ type: "minimizeWindow" } satisfies ReviewRunBrowserStep],
        restore: [{ type: "restoreWindow" } satisfies ReviewRunBrowserStep],
        controlTab: false,
      };
    case "window_hidden":
      return {
        induce: [{ type: "hideWindow" } satisfies ReviewRunBrowserStep],
        restore: [{ type: "showWindow" } satisfies ReviewRunBrowserStep],
        controlTab: false,
      };
    case "native_set_visible_false":
      return {
        induce: [{ type: "hide" } satisfies ReviewRunBrowserStep],
        restore: [{ type: "show", bounds } satisfies ReviewRunBrowserStep],
        controlTab: false,
      };
    case "conversation_switched": {
      if (!execution.alternateConversationId) {
        throw infrastructureInconclusive(
          "conversation_switched requires a factual alternate conversation",
        );
      }
      return {
        induce: [
          {
            type: "switchConversation",
            conversationId: execution.alternateConversationId,
          } satisfies ReviewRunBrowserStep,
        ],
        restore: [{ type: "resumeConversation" } satisfies ReviewRunBrowserStep],
        controlTab: false,
      };
    }
  }
}

function isHiddenInductionStep(step: ReviewRunBrowserStep): boolean {
  return [
    "deselectTab",
    "suppressPanelWithOverlay",
    "minimizeWindow",
    "hideWindow",
    "hide",
    "switchConversation",
  ].includes(step.type);
}

/** Probe-side driver over the productive ReviewRunBrowserRunner path. Every
 * transition step is confirmed inside the runner against an independent
 * observable and a capture event correlated to the same run/capture. A control
 * or confirmation failure is infrastructure_inconclusive; failures after the
 * confirmed hidden transition are proof_failed. */
export class ReviewRunHiddenViewDriver {
  constructor(
    private readonly runner: ReviewRunBrowserRunner,
    private readonly execution: ReviewRunHiddenViewDriverExecution,
  ) {}

  async runScenario(scenarioPlan: HiddenViewScenarioPlan): Promise<{
    captureDir: string;
    tracePath: string;
    runId: string;
    attemptId: string;
    runtimeOperation?: unknown;
    captureSessionId?: string;
  }> {
    if (!hiddenViewDriverStates.includes(scenarioPlan.hiddenState)) {
      throw infrastructureInconclusive(`unsupported hidden-view state ${scenarioPlan.hiddenState}`);
    }
    const markers = this.execution.frameMarkers ?? {
      beforeHidden: 10,
      duringHidden: 40,
      afterHidden: 70,
    };
    const control = hiddenSteps(scenarioPlan.hiddenState, this.execution);
    const steps: ReviewRunBrowserStep[] = [
      { type: "navigate", url: scenarioPlan.fixtureUrl },
      { type: "setFrameMarker", frameMarker: markers.beforeHidden },
      { type: "checkpoint", kind: "beforeHidden", frameMarker: markers.beforeHidden },
      { type: "setFrameMarker", frameMarker: markers.duringHidden },
      ...control.induce,
      { type: "checkpoint", kind: "duringHidden", frameMarker: markers.duringHidden },
      ...control.restore,
      { type: "setFrameMarker", frameMarker: markers.afterHidden },
      { type: "checkpoint", kind: "afterHidden", frameMarker: markers.afterHidden },
    ];
    const tracePath = this.execution.tracePathForScenario(scenarioPlan.hiddenState);
    let hiddenTransitionConfirmed = false;
    try {
      const result = await this.runner.run({
        ...this.execution,
        steps,
        controlTab: control.controlTab,
        hiddenView: { hiddenState: scenarioPlan.hiddenState, tracePath },
        onStep: (step) => {
          if (isHiddenInductionStep(step)) hiddenTransitionConfirmed = true;
        },
      });
      return {
        captureDir: result.captureDirectory,
        tracePath,
        runId: this.execution.scope.runId,
        attemptId: this.execution.attemptId,
        ...(result.runtimeOperation !== undefined
          ? { runtimeOperation: result.runtimeOperation }
          : {}),
        captureSessionId: result.captureSessionId,
      };
    } catch (error) {
      if (error instanceof ReviewHiddenControlError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new ReviewHiddenControlError(
        `${scenarioPlan.hiddenState} scenario failed: ${message}`,
        hiddenTransitionConfirmed ? "proof_failed" : "infrastructure_inconclusive",
      );
    }
  }
}

type CreateRunnerInput = Parameters<typeof createReviewRunBrowserRunner>[0];

/** Composition boundary consumed by probe execution: the orchestrator receives
 * a driver already bound to the productive runner/ledger path. It does not
 * admit a ReviewRun, execute a probe or manufacture evidence. */
export function createReviewRunHiddenViewDriver(
  input: CreateRunnerInput & {
    driverExecution: ReviewRunHiddenViewDriverExecution;
    runnerFactory?(input: CreateRunnerInput): ReviewRunBrowserRunner;
  },
): ReviewRunHiddenViewDriver {
  const runner = (input.runnerFactory ?? createReviewRunBrowserRunner)(input);
  return new ReviewRunHiddenViewDriver(runner, input.driverExecution);
}

type ScenarioRunnerInput = Omit<CreateRunnerInput, "artifactRoot"> & { artifactRoot: string };

/** Orchestrator-facing driver factory for the six-scenario probe matrix. Each
 * scenario resolves its own execution facts (attempt/run binding) immediately
 * before dispatch; reusing one static execution across scenarios would reuse
 * settled attempts and cannot execute the matrix. Admission of each ReviewRun
 * remains outside this boundary. */
export function createReviewRunHiddenViewScenarioDriver(
  input: ScenarioRunnerInput & {
    executionForScenario(hiddenState: HiddenViewDriverState): ReviewRunHiddenViewDriverExecution;
    runnerFactory?(input: ScenarioRunnerInput): ReviewRunBrowserRunner;
  },
): {
  runScenario(plan: HiddenViewScenarioPlan): Promise<{
    captureDir: string;
    tracePath: string;
    runId: string;
    attemptId: string;
    runtimeOperation?: unknown;
    captureSessionId?: string;
  }>;
} {
  const { executionForScenario, runnerFactory, ...runnerInput } = input;
  return {
    async runScenario(plan) {
      const driver = createReviewRunHiddenViewDriver({
        ...runnerInput,
        driverExecution: executionForScenario(plan.hiddenState),
        ...(runnerFactory ? { runnerFactory } : {}),
      });
      return driver.runScenario(plan);
    },
  };
}
