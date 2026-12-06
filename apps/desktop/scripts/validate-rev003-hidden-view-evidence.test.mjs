import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, test } from "vitest";

import { validateRev003HiddenViewEvidence } from "./validate-rev003-hidden-view-evidence.mjs";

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
  return fixture;
}

function makeEvidence() {
  const scenarios = [
    addEvidenceFields(clone(contract.fixtures.tabDeselectedCaptureContinues), "tab_deselected"),
    addEvidenceFields(clone(contract.fixtures.windowMinimizedCaptureContinues), "window_minimized"),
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
    runId: "run-hidden-view-001",
    attemptId: "attempt-1",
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
  for (const scenario of document.scenarios) {
    scenario.evidencePackage.manifest.runId = document.runId;
    scenario.evidencePackage.manifest.attemptId = document.attemptId;
  }
  return document;
}

function validEvidence() {
  return alignManifestIds(makeEvidence());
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

test("scenario manifest identity must match top-level run identity", () => {
  const run = validEvidence();
  run.scenarios[0].evidencePackage.manifest.runId = "other-run";
  expectInvalid(run, "manifest.runId: must match top-level runId");

  const attempt = validEvidence();
  attempt.scenarios[1].evidencePackage.manifest.attemptId = "attempt-2";
  expectInvalid(attempt, "manifest.attemptId: must match top-level attemptId");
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
    const result = validateRev003HiddenViewEvidence(document, {
      root,
      measureDuration: (path) => {
        const scenario = document.scenarios.find((item) =>
          path.includes(item.hiddenTransition.hiddenState),
        );
        return scenario.evidencePackage.ffprobeDurationSeconds;
      },
    });
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);

    document.scenarios[0].evidencePackage.video.sizeBytes += 1;
    expectInvalid(document, "video.sizeBytes: expected", {
      root,
      measureDuration: () => document.scenarios[0].evidencePackage.ffprobeDurationSeconds,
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
      measureDuration: () => 5.5,
    });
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
    expectInvalid(document, "independently measured", { root, measureDuration: () => 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
