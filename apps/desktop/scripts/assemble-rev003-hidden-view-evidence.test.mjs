import { expect, test } from "vitest";

import { assembleHiddenViewEvidence } from "./assemble-rev003-hidden-view-evidence.mjs";

const artifact = (ref, letter) => ({
  artifactRef: ref,
  path: `${ref}.bin`,
  sha256: letter.repeat(64),
  sizeBytes: 1,
  measuredAtExecution: true,
});

function scenario(hiddenState, conversationSwitchOnly = false) {
  const events = [
    {
      sequence: 1,
      type: "capture_started",
      visibility: "visible",
      reviewRunId: "run-hidden",
      conversationId: "conversation-a",
    },
    {
      sequence: 2,
      type: hiddenState,
      visibility: "hidden",
      reviewRunId: "run-hidden",
      conversationId: conversationSwitchOnly ? "conversation-b" : "conversation-a",
    },
    {
      sequence: 3,
      type: "restored",
      visibility: "visible",
      reviewRunId: "run-hidden",
      conversationId: conversationSwitchOnly ? "conversation-b" : "conversation-a",
    },
  ];
  return {
    fixtureKind: "positive_hidden_continuity",
    ownership: {
      schemaVersion: 1,
      reviewRunId: "run-hidden",
      captureSessionId: `capture-${hiddenState}`,
      ownerType: "review_run_execution",
      visualComponentOwnsCapture: false,
      viewIsConsumerOnly: true,
      ownerActive: true,
    },
    hiddenTransition: {
      schemaVersion: 1,
      hiddenState,
      sameReviewRun: true,
      conversationSwitchOnly,
      captureContinuesWhileHidden: true,
      transitionEvents: events,
    },
    checkpoints: {
      beforeHidden: {
        sequence: 1,
        videoOffsetMs: 1000,
        frameMarker: 10,
        observedVisibility: "visible",
        artifactRefs: ["video"],
      },
      duringHidden: {
        sequence: 2,
        videoOffsetMs: 2500,
        frameMarker: 40,
        observedVisibility: "hidden",
        artifactRefs: ["video"],
      },
      afterHidden: {
        sequence: 3,
        videoOffsetMs: 4000,
        frameMarker: 70,
        observedVisibility: "visible",
        artifactRefs: ["video"],
      },
    },
    evidencePackage: {
      schemaVersion: 1,
      video: {
        ...artifact(`video-${hiddenState}`, "a"),
        finalized: true,
        includesHiddenInterval: true,
        playableVerified: true,
        visualMarkerEncoding: "hidden-view-rgba-v1",
      },
      trace: { ...artifact(`trace-${hiddenState}`, "b"), sameExecution: true },
      screenshot: { ...artifact(`screenshot-${hiddenState}`, "c"), finalCheckpoint: true },
      eventLog: { ...artifact(`events-${hiddenState}`, "d"), captureTransitionEvents: true },
      manifest: {
        ...artifact(`manifest-${hiddenState}`, "e"),
        runId: "run-real",
        attemptId: "attempt-1",
      },
      finalizedBeforeRemoval: true,
      sha256Verified: true,
      ffprobeDurationSeconds: 5,
    },
    stopContract: {
      closeHostingTabStopsCapture: true,
      closeWorkspaceStopsCapture: true,
      cancelOrCompleteRunStopsCapture: true,
      containerRemovalStopsCapture: true,
      hiddenStateAloneStopsCapture: false,
      conversationSwitchWithinSameRunStopsCapture: false,
    },
  };
}

const negativeControls = [
  "close_hosting_tab",
  "close_workspace",
  "cancel_review_run",
  "complete_review_run",
  "container_removed",
].map((trigger) => ({
  reviewRunId: `negative-${trigger}`,
  captureSessionId: `capture-${trigger}`,
  trigger,
  captureStopped: true,
  ownerStopped: true,
  artifactFinalized: trigger !== "container_removed",
  mandatoryStop: true,
  stopWasCausedByHiddenState: false,
  proofOutcome:
    trigger === "container_removed"
      ? "fail_closed_no_hidden_view_proof"
      : "negative_control_stopped_after_finalization",
}));

test("assembles a valid scoped evidence document without upgrading claims", () => {
  const document = assembleHiddenViewEvidence({
    runId: "run-real",
    attemptId: "attempt-1",
    scenarios: [
      scenario("tab_deselected"),
      scenario("window_minimized"),
      scenario("conversation_switched", true),
    ],
    negativeControls,
  });
  expect(document.claims).toEqual({
    productWideReady: false,
    multiplatformSupport: false,
    separateWorkflowRunTemporalStability: false,
    rev003Homologated: false,
  });
  expect(document.scenarios).toHaveLength(3);
});

test("fails closed when a required hidden scenario is absent", () => {
  expect(() =>
    assembleHiddenViewEvidence({
      runId: "run-real",
      attemptId: "attempt-1",
      scenarios: [scenario("tab_deselected")],
      negativeControls,
    }),
  ).toThrow("missing required hidden state");
});
