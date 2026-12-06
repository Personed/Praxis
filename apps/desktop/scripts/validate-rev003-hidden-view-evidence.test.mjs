import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, test } from "vitest";

import { rev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";
import {
  decodeHiddenViewVisualMarkerRGBA,
  hiddenViewVisualMarkerEncoding,
  hiddenViewVisualMarkerLayout,
  validateRev003HiddenViewEvidence,
} from "./validate-rev003-hidden-view-evidence.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev003-hidden-view-contract.json", import.meta.url),
    "utf8",
  ),
);

const artifactKeys = ["video", "trace", "screenshot", "eventLog", "manifest"];

function clone(value) {
  return structuredClone(value);
}

function addEvidenceFields(fixture, state) {
  for (const key of artifactKeys) {
    const artifact = fixture.evidencePackage[key];
    artifact.path = `${state}/${key}.bin`;
    artifact.sizeBytes = 128;
    artifact.measuredAtExecution = true;
  }
  fixture.evidencePackage.video.visualMarkerEncoding = hiddenViewVisualMarkerEncoding;
  return fixture;
}

function makeEvidence() {
  const scenarios = [
    addEvidenceFields(clone(contract.fixtures.tabDeselectedCaptureContinues), "tab_deselected"),
    addEvidenceFields(
      clone(contract.fixtures.panelSuppressedByOverlayCaptureContinues),
      "panel_suppressed_by_overlay",
    ),
    addEvidenceFields(clone(contract.fixtures.windowMinimizedCaptureContinues), "window_minimized"),
    addEvidenceFields(clone(contract.fixtures.windowHiddenCaptureContinues), "window_hidden"),
    addEvidenceFields(
      clone(contract.fixtures.nativeSetVisibleFalseCaptureContinues),
      "native_set_visible_false",
    ),
    addEvidenceFields(
      clone(contract.fixtures.conversationSwitchSameRunCaptureContinues),
      "conversation_switched",
    ),
  ];
  return {
    schemaVersion: 1,
    evidenceKind: "rev003-hidden-view-evidence",
    status: "executed_linux_x64_hidden_view_probe_not_homologated",
    scope:
      "one Linux x64 hidden-view probe execution in one workflow run/revision; no product-wide READY, multiplatform, temporal-stability or REV-003 homologation claim",
    platform: { os: "linux", arch: "x64" },
    platformScope: rev003LinuxX64OwnerScope,
    artifactsMeasuredAtExecution: true,
    scenarios,
    negativeControls: clone(contract.fixtures.mandatoryStopMatrix.negativeControls),
    claims: {
      productWideReady: false,
      multiplatformSupport: false,
      separateWorkflowRunTemporalStability: false,
      rev003Homologated: false,
    },
  };
}

function alignManifestIds(document) {
  for (const [index, scenario] of document.scenarios.entries()) {
    scenario.evidencePackage.manifest.runId = scenario.ownership.reviewRunId;
    scenario.evidencePackage.manifest.attemptId = `attempt-scenario-${index + 1}`;
  }
  return document;
}

function validEvidence() {
  return alignManifestIds(makeEvidence());
}

function validRootOptions(document, extra = {}) {
  return {
    measureDuration: (path) => {
      const scenario = document.scenarios.find((item) =>
        path.includes(item.hiddenTransition.hiddenState),
      );
      return scenario.evidencePackage.ffprobeDurationSeconds;
    },
    readVisualMarker: (path, videoOffsetMs) => {
      const scenario = document.scenarios.find((item) =>
        path.includes(item.hiddenTransition.hiddenState),
      );
      const checkpoint = Object.values(scenario.checkpoints).find(
        (item) => item.videoOffsetMs === videoOffsetMs,
      );
      return checkpoint.frameMarker;
    },
    ...extra,
  };
}

function materializeArtifactContents(root, document) {
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const scenario of document.scenarios) {
    const ownership = scenario.ownership;
    const embeddedTransitions = scenario.hiddenTransition.transitionEvents.map((event, index) => ({
      ...event,
      captureSessionId: event.captureSessionId ?? ownership.captureSessionId,
      videoOffsetMs: event.videoOffsetMs ?? 250 + index * 250,
    }));
    const artifactEvents = [
      ...embeddedTransitions,
      {
        sequence: embeddedTransitions.length + 1,
        type: "frame_captured",
        visibility: "visible",
        reviewRunId: ownership.reviewRunId,
        captureSessionId: ownership.captureSessionId,
        conversationId: embeddedTransitions[0]?.conversationId ?? "conversation-synthetic",
        videoOffsetMs: 5000,
        detail: "frames/000001.png",
      },
    ];
    const ownerManifest = {
      schemaVersion: 1,
      reviewRunId: ownership.reviewRunId,
      captureSessionId: ownership.captureSessionId,
      tabId: "tab-synthetic",
      ownerType: "review_run_execution",
      visualComponentOwnsCapture: false,
      viewIsConsumerOnly: true,
      ownerActive: false,
      stopReason: "complete_review_run",
      finalizedBeforeRemoval: true,
      frameCount: 1,
      events: artifactEvents.length,
      checkpoints: scenario.checkpoints,
    };
    const executionManifest = {
      schemaVersion: 1,
      runId: scenario.evidencePackage.manifest.runId,
      attemptId: scenario.evidencePackage.manifest.attemptId,
      hiddenState: scenario.hiddenTransition.hiddenState,
      ownerManifest,
      generatedBy: "synthetic-validator-test",
    };
    const contents = {
      video: Buffer.from(`${scenario.hiddenTransition.hiddenState}:video`),
      trace: Buffer.from('{"action":"synthetic-transition"}\n'),
      screenshot: Buffer.concat([pngMagic, Buffer.from("synthetic-png")]),
      eventLog: Buffer.from(`${artifactEvents.map((event) => JSON.stringify(event)).join("\n")}\n`),
      manifest: Buffer.from(`${JSON.stringify(executionManifest, null, 2)}\n`),
    };
    for (const key of artifactKeys) {
      const artifact = scenario.evidencePackage[key];
      const content = contents[key];
      artifact.sizeBytes = content.length;
      artifact.sha256 = createHash("sha256").update(content).digest("hex");
      const path = join(root, artifact.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
  }
}

function expectInvalid(document, messagePart, options = {}) {
  const result = validateRev003HiddenViewEvidence(document, options);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("synthetic hidden-view evidence shape is valid without inflated claims", () => {
  const document = validEvidence();
  const result = validateRev003HiddenViewEvidence(document);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(document.status).toContain("not_homologated");
  expect(document.claims.rev003Homologated).toBe(false);
});

test("required positive hidden states cannot be omitted", () => {
  const missingWindow = validEvidence();
  missingWindow.scenarios = missingWindow.scenarios.filter(
    (scenario) => scenario.hiddenTransition.hiddenState !== "window_minimized",
  );
  expectInvalid(missingWindow, "missing required hidden state window_minimized");

  const missingConversation = validEvidence();
  missingConversation.scenarios = missingConversation.scenarios.filter(
    (scenario) => scenario.hiddenTransition.hiddenState !== "conversation_switched",
  );
  expectInvalid(missingConversation, "missing required hidden state conversation_switched");
});

test("evidence validation rejects scenarios without factual confirmation or with non-pass outcome", () => {
  const missing = validEvidence();
  delete missing.scenarios[0].hiddenTransition.transitionEvents[1].factualConfirmation;
  expectInvalid(missing, "hidden transitions require factual confirmation");

  const wrongCapture = validEvidence();
  wrongCapture.scenarios[0].hiddenTransition.transitionEvents[1].factualConfirmation.captureSessionId =
    "other-capture";
  expectInvalid(wrongCapture, "captureSessionId: must correlate to the same capture session");

  const inconclusive = validEvidence();
  inconclusive.scenarios[0].hiddenTransition.proofOutcome = "infrastructure_inconclusive";
  expectInvalid(inconclusive, "positive evidence scenarios must be proof_pass");
});

test("top-level evidence remains scoped to Linux x64 and not homologated", () => {
  const platform = validEvidence();
  platform.platform.os = "darwin";
  expectInvalid(platform, "platform must be linux/x64");

  const ready = validEvidence();
  ready.claims.productWideReady = true;
  expectInvalid(ready, "productWideReady: must remain false");

  const homologated = validEvidence();
  homologated.status = "executed_linux_x64_hidden_view_probe";
  expectInvalid(homologated, "explicitly not_homologated");
});

test("scenario manifest identity is factual and independent per scenario", () => {
  const mismatchedOwner = validEvidence();
  mismatchedOwner.scenarios[0].evidencePackage.manifest.runId = "other-run";
  expectInvalid(mismatchedOwner, "manifest.runId: must match scenario ownership reviewRunId");

  const reusedRun = validEvidence();
  reusedRun.scenarios[1].evidencePackage.manifest.runId =
    reusedRun.scenarios[0].evidencePackage.manifest.runId;
  expectInvalid(reusedRun, "productive runId must be independent per scenario");

  const reusedAttempt = validEvidence();
  reusedAttempt.scenarios[1].evidencePackage.manifest.attemptId =
    reusedAttempt.scenarios[0].evidencePackage.manifest.attemptId;
  expectInvalid(reusedAttempt, "productive attemptId must be independent per scenario");
});

test("external observation correlation is explicitly non-productive when present", () => {
  const valid = validEvidence();
  valid.externalCorrelation = {
    observationRunId: "gh-run-1",
    observationAttemptId: "gh-attempt-1",
    nonProductiveCorrelationOnly: true,
    provenanceSourceOfTruth: "per_scenario_productive_execution_facts",
  };
  expect(validateRev003HiddenViewEvidence(valid).valid).toBe(true);

  const productive = validEvidence();
  productive.externalCorrelation = {
    observationRunId: "gh-run-1",
    observationAttemptId: "gh-attempt-1",
    nonProductiveCorrelationOnly: false,
    provenanceSourceOfTruth: "per_scenario_productive_execution_facts",
  };
  expectInvalid(productive, "nonProductiveCorrelationOnly: must remain true");

  const wrongSource = validEvidence();
  wrongSource.externalCorrelation = {
    observationRunId: "gh-run-1",
    observationAttemptId: "gh-attempt-1",
    nonProductiveCorrelationOnly: true,
    provenanceSourceOfTruth: "external_ci_identity",
  };
  expectInvalid(wrongSource, "provenanceSourceOfTruth");
});

test("artifact size hash and execution-time measurement metadata are mandatory", () => {
  const missingPath = validEvidence();
  delete missingPath.scenarios[0].evidencePackage.video.path;
  expectInvalid(missingPath, "video.path: must be a non-empty string");

  const badSize = validEvidence();
  badSize.scenarios[0].evidencePackage.video.sizeBytes = 0;
  expectInvalid(badSize, "video.sizeBytes: must be a positive integer");

  const lateMeasurement = validEvidence();
  lateMeasurement.scenarios[0].evidencePackage.video.measuredAtExecution = false;
  expectInvalid(lateMeasurement, "hashes/sizes must be measured at execution time");
});

test("root validation verifies artifact bytes hashes and independent duration", () => {
  const root = mkdtempSync(join(tmpdir(), "hidden-view-evidence-"));
  try {
    const document = validEvidence();
    materializeArtifactContents(root, document);
    const result = validateRev003HiddenViewEvidence(document, {
      root,
      ...validRootOptions(document),
    });
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);

    document.scenarios[0].evidencePackage.video.sizeBytes += 1;
    expectInvalid(document, "video.sizeBytes: expected", {
      root,
      ...validRootOptions(document),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("artifact paths cannot escape the evidence root", () => {
  const root = mkdtempSync(join(tmpdir(), "hidden-view-evidence-"));
  try {
    const document = validEvidence();
    document.scenarios[0].evidencePackage.video.path = "../outside.webm";
    expectInvalid(document, "must stay inside the evidence root", {
      root,
      ...validRootOptions(document),
    });

    const outsideRoot = mkdtempSync(join(tmpdir(), "hidden-view-outside-"));
    try {
      const outside = join(outsideRoot, "outside.webm");
      writeFileSync(outside, "outside");
      symlinkSync(outside, join(root, "video-link.webm"));
      const symlinked = validEvidence();
      symlinked.scenarios[0].evidencePackage.video.path = "video-link.webm";
      expectInvalid(symlinked, "must stay inside the evidence root", {
        root,
        ...validRootOptions(symlinked),
      });
    } finally {
      rmSync(outsideRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("independent ffprobe duration must match the reported duration", () => {
  const root = mkdtempSync(join(tmpdir(), "hidden-view-evidence-"));
  try {
    const document = validEvidence();
    for (const scenario of document.scenarios) {
      for (const key of artifactKeys) {
        const artifact = scenario.evidencePackage[key];
        const content = Buffer.from(`${scenario.hiddenTransition.hiddenState}:${key}:bytes`);
        artifact.sizeBytes = content.length;
        artifact.sha256 = createHash("sha256").update(content).digest("hex");
        const path = join(root, artifact.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      }
    }
    expectInvalid(document, "independently measured", {
      root,
      ...validRootOptions(document, { measureDuration: () => 1 }),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("visual marker encoding is mandatory and decoded video bits must match metadata", () => {
  const root = mkdtempSync(join(tmpdir(), "hidden-view-evidence-"));
  try {
    const document = validEvidence();
    for (const scenario of document.scenarios) {
      for (const key of artifactKeys) {
        const artifact = scenario.evidencePackage[key];
        const content = Buffer.from(`${scenario.hiddenTransition.hiddenState}:${key}:bytes`);
        artifact.sizeBytes = content.length;
        artifact.sha256 = createHash("sha256").update(content).digest("hex");
        const path = join(root, artifact.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      }
    }

    const missingEncoding = validEvidence();
    delete missingEncoding.scenarios[0].evidencePackage.video.visualMarkerEncoding;
    expectInvalid(missingEncoding, `must be ${hiddenViewVisualMarkerEncoding}`);

    expectInvalid(document, "metadata", {
      root,
      ...validRootOptions(document, { readVisualMarker: () => 999999 }),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hidden-view RGBA visual marker decoder reads a uint32 marker", () => {
  const layout = hiddenViewVisualMarkerLayout;
  const marker = 0xdecafbad;
  const cells = layout.magicBits.length + layout.markerBits;
  const width = cells * layout.cellWidth;
  const height = layout.cellHeight;
  const frame = Buffer.alloc(width * height * 4, 255);
  const markerBits = marker.toString(2).padStart(layout.markerBits, "0");
  const bits = layout.magicBits + markerBits;
  for (const [index, bit] of [...bits].entries()) {
    const value = bit === "1" ? 255 : 0;
    for (let y = 0; y < layout.cellHeight; y++) {
      for (let x = 0; x < layout.cellWidth; x++) {
        const px = index * layout.cellWidth + x;
        const offset = (y * width + px) * 4;
        frame[offset] = value;
        frame[offset + 1] = value;
        frame[offset + 2] = value;
        frame[offset + 3] = 255;
      }
    }
  }
  expect(decodeHiddenViewVisualMarkerRGBA(frame, width, height)).toBe(marker);
  const firstCenterOffset =
    (Math.floor(layout.cellHeight / 2) * width + Math.floor(layout.cellWidth / 2)) * 4;
  frame[firstCenterOffset] = 0;
  frame[firstCenterOffset + 1] = 0;
  frame[firstCenterOffset + 2] = 0;
  expect(() => decodeHiddenViewVisualMarkerRGBA(frame, width, height)).toThrow("magic bits");
});

test("negative controls remain mandatory and forced container removal stays fail-closed", () => {
  const missing = validEvidence();
  missing.negativeControls = missing.negativeControls.filter(
    (control) => control.trigger !== "close_workspace",
  );
  expectInvalid(missing, "missing mandatory trigger close_workspace");

  const inflated = validEvidence();
  inflated.negativeControls.find(
    (control) => control.trigger === "container_removed",
  ).proofOutcome = "negative_control_stopped_after_finalization";
  expectInvalid(inflated, "forced container removal must fail closed");
});

test("root validation rejects embedded metadata inconsistent with artifact bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "hidden-view-evidence-"));
  try {
    const document = validEvidence();
    materializeArtifactContents(root, document);
    document.scenarios[0].hiddenTransition.transitionEvents[1].visibility = "visible";
    expectInvalid(
      document,
      "artifact transition events do not match embedded transition metadata",
      {
        root,
        ...validRootOptions(document),
      },
    );

    const manifestDrift = validEvidence();
    materializeArtifactContents(root, manifestDrift);
    manifestDrift.scenarios[0].checkpoints.beforeHidden.frameMarker = 999;
    expectInvalid(
      manifestDrift,
      "ownerManifest.checkpoints: must match embedded checkpoint metadata",
      {
        root,
        ...validRootOptions(manifestDrift),
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("artifact refs and paths must be unique inside a scenario", () => {
  const duplicated = validEvidence();
  duplicated.scenarios[0].evidencePackage.trace.artifactRef =
    duplicated.scenarios[0].evidencePackage.video.artifactRef;
  expectInvalid(duplicated, "artifactRef: must be unique inside the scenario");
  duplicated.scenarios[0].evidencePackage.trace.path =
    duplicated.scenarios[0].evidencePackage.video.path;
  expectInvalid(duplicated, "path: must be unique inside the scenario");
});
