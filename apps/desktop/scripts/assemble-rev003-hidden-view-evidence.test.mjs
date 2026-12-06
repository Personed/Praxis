import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, test } from "vitest";

import { assembleHiddenViewEvidence } from "./assemble-rev003-hidden-view-evidence.mjs";
import { rev003HiddenViewTransitionControls } from "./rev003-hidden-view-transition-controls.mjs";

const artifact = (ref, letter) => ({
  artifactRef: ref,
  path: `${ref}.bin`,
  sha256: letter.repeat(64),
  sizeBytes: 1,
  measuredAtExecution: true,
});

function scenario(hiddenState, conversationSwitchOnly = false) {
  const reviewRunId = `run-hidden-${hiddenState}`;
  const attemptId = `attempt-${hiddenState}`;
  const events = [
    {
      sequence: 1,
      type: "capture_started",
      visibility: "visible",
      reviewRunId,
      conversationId: "conversation-a",
    },
    {
      sequence: 2,
      type: hiddenState,
      visibility: "hidden",
      reviewRunId,
      conversationId: conversationSwitchOnly ? "conversation-b" : "conversation-a",
      factualConfirmation: {
        schemaVersion: 1,
        mechanism: rev003HiddenViewTransitionControls[hiddenState],
        evidence: {
          observable: "synthetic-independent-observable",
          observation: "hidden transition independently confirmed",
        },
        independentObservable: true,
        confirmed: true,
        reviewRunId,
        captureSessionId: `capture-${hiddenState}`,
      },
    },
    {
      sequence: 3,
      type: "restored",
      visibility: "visible",
      reviewRunId,
      conversationId: conversationSwitchOnly ? "conversation-b" : "conversation-a",
    },
  ];
  return {
    fixtureKind: "positive_hidden_continuity",
    ownership: {
      schemaVersion: 1,
      reviewRunId,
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
      proofOutcome: "proof_pass",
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
        runId: reviewRunId,
        attemptId,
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
      measurementProvenance: {
        lifecycleTriggerFacts: "measured_negative_control_matrix_before_scenarios",
        hiddenContinuationInvariants: "verified_by_required_scenario_matrix_during_execution",
      },
    },
  };
}

const artifactKeys = ["video", "trace", "screenshot", "eventLog", "manifest"];

function validationOptions() {
  return {
    measureDuration: () => 5,
    readVisualMarker: (_path, offsetMs) => (offsetMs < 2000 ? 10 : offsetMs < 3500 ? 40 : 70),
  };
}

function materializeScenario(scenario) {
  const artifactRoot = mkdtempSync(
    join(tmpdir(), `hidden-source-${scenario.hiddenTransition.hiddenState}-`),
  );
  const ownership = scenario.ownership;
  const transitions = scenario.hiddenTransition.transitionEvents.map((event, index) => ({
    ...event,
    captureSessionId: ownership.captureSessionId,
    videoOffsetMs: event.videoOffsetMs ?? 250 + index * 250,
  }));
  const events = [
    ...transitions,
    {
      sequence: transitions.length + 1,
      type: "frame_captured",
      visibility: "visible",
      reviewRunId: ownership.reviewRunId,
      captureSessionId: ownership.captureSessionId,
      conversationId: transitions[0]?.conversationId ?? "conversation-a",
      videoOffsetMs: 5000,
    },
  ];
  const ownerManifest = {
    schemaVersion: 1,
    reviewRunId: ownership.reviewRunId,
    captureSessionId: ownership.captureSessionId,
    ownerType: "review_run_execution",
    visualComponentOwnsCapture: false,
    viewIsConsumerOnly: true,
    ownerActive: false,
    stopReason: "complete_review_run",
    finalizedBeforeRemoval: true,
    frameCount: 1,
    events: events.length,
    checkpoints: scenario.checkpoints,
  };
  const manifest = {
    schemaVersion: 1,
    runId: scenario.evidencePackage.manifest.runId,
    attemptId: scenario.evidencePackage.manifest.attemptId,
    hiddenState: scenario.hiddenTransition.hiddenState,
    ownerManifest,
  };
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const contents = {
    video: Buffer.from("video"),
    trace: Buffer.from('{"action":"synthetic"}\n'),
    screenshot: png,
    eventLog: Buffer.from(`${events.map((event) => JSON.stringify(event)).join("\n")}\n`),
    manifest: Buffer.from(JSON.stringify(manifest)),
  };
  for (const key of artifactKeys) {
    const artifact = scenario.evidencePackage[key];
    const content = contents[key];
    const path = join(artifactRoot, artifact.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    artifact.sha256 = createHash("sha256").update(content).digest("hex");
    artifact.sizeBytes = content.length;
  }
  return { artifactRoot, scenario };
}

function evidenceRoot() {
  return mkdtempSync(join(tmpdir(), "hidden-evidence-root-"));
}

function scenarioEntries() {
  return [
    scenario("tab_deselected"),
    scenario("panel_suppressed_by_overlay"),
    scenario("window_minimized"),
    scenario("window_hidden"),
    scenario("native_set_visible_false"),
    scenario("conversation_switched", true),
  ].map(materializeScenario);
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
    evidenceRoot: evidenceRoot(),
    externalCorrelation: {
      observationRunId: "gh-run-1",
      observationAttemptId: "gh-attempt-1",
      nonProductiveCorrelationOnly: true,
      provenanceSourceOfTruth: "per_scenario_productive_execution_facts",
    },
    validationOptions: validationOptions(),
    scenarios: scenarioEntries(),
    negativeControls,
  });
  expect(document.claims).toEqual({
    productWideReady: false,
    multiplatformSupport: false,
    separateWorkflowRunTemporalStability: false,
    rev003Homologated: false,
  });
  expect(document.externalCorrelation.nonProductiveCorrelationOnly).toBe(true);
  expect(document.runId).toBeUndefined();
  expect(document.attemptId).toBeUndefined();
  expect(document.scenarios).toHaveLength(6);
  expect(document.scenarios[0].evidencePackage.video.path).toMatch(/^scenarios\//);
  expect(new Set(document.scenarios.map((entry) => entry.evidencePackage.video.path)).size).toBe(6);
});

test("fails closed when a required hidden scenario is absent", () => {
  expect(() =>
    assembleHiddenViewEvidence({
      evidenceRoot: evidenceRoot(),
      validationOptions: validationOptions(),
      scenarios: [materializeScenario(scenario("tab_deselected"))],
      negativeControls,
    }),
  ).toThrow("missing required hidden state");
});

test("fails closed when source bytes do not match packaged metadata", () => {
  const entries = scenarioEntries();
  const video = entries[0].scenario.evidencePackage.video;
  writeFileSync(join(entries[0].artifactRoot, video.path), "tampered");
  expect(() =>
    assembleHiddenViewEvidence({
      evidenceRoot: evidenceRoot(),
      validationOptions: validationOptions(),
      scenarios: entries,
      negativeControls,
    }),
  ).toThrow("source bytes do not match packaged metadata");
});

test("does not use hiddenState as a path component before validation", () => {
  const entries = scenarioEntries();
  const escapeName = `rev003-hidden-escape-${process.pid}`;
  entries[0].scenario.hiddenTransition.hiddenState = `../../../${escapeName}`;
  const root = evidenceRoot();
  expect(() =>
    assembleHiddenViewEvidence({
      evidenceRoot: root,
      validationOptions: validationOptions(),
      scenarios: entries,
      negativeControls,
    }),
  ).toThrow("assembled hidden-view evidence is invalid");
  expect(existsSync(join(tmpdir(), escapeName))).toBe(false);
  rmSync(join(tmpdir(), escapeName), { recursive: true, force: true });
});
