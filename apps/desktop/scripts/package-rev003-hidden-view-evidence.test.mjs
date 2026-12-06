import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { hiddenViewMarkerBits } from "../rev003-hidden-view-fixture/marker-renderer.js";
import { packageHiddenViewScenario } from "./package-rev003-hidden-view-evidence.mjs";

const cleanup = [];
afterEach(() => {
  for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});

const stopContract = {
  closeHostingTabStopsCapture: true,
  closeWorkspaceStopsCapture: true,
  cancelOrCompleteRunStopsCapture: true,
  containerRemovalStopsCapture: true,
};

function makeCapture(root) {
  const captureDir = join(root, "capture");
  mkdirSync(join(captureDir, "frames"), { recursive: true });
  const writeMarkerPng = (path, marker) => {
    const width = 384;
    const height = 8;
    const raw = Buffer.alloc(width * height * 4, 255);
    const bits = hiddenViewMarkerBits(marker);
    for (const [index, bit] of [...bits].entries()) {
      const value = bit === "1" ? 255 : 0;
      for (let y = 0; y < 8; y++)
        for (let x = index * 8; x < (index + 1) * 8; x++) {
          const offset = (y * width + x) * 4;
          raw[offset] = value;
          raw[offset + 1] = value;
          raw[offset + 2] = value;
        }
    }
    const rawPath = `${path}.rgba`;
    writeFileSync(rawPath, raw);
    execFileSync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      "384x8",
      "-i",
      rawPath,
      "-frames:v",
      "1",
      path,
    ]);
  };
  const offsets = [100, 600, 1100, 1600, 2100];
  const markers = [10, 20, 40, 70, 80];
  const index = [];
  offsets.forEach((videoOffsetMs, indexZero) => {
    const sequence = indexZero + 1;
    const frame = `${String(sequence).padStart(6, "0")}.png`;
    const png = join(captureDir, "frames", frame);
    writeMarkerPng(png, markers[indexZero]);
    index.push({ frame, sha256: "x", sizeBytes: 1, sequence, videoOffsetMs });
  });
  writeFileSync(
    join(captureDir, "frames", "index.jsonl"),
    `${index.map((row) => JSON.stringify(row)).join("\n")}\n`,
  );
  const events = [
    {
      sequence: 1,
      type: "capture_started",
      visibility: "visible",
      reviewRunId: "review-run-real",
      captureSessionId: "capture-real",
      conversationId: "conversation-a",
      videoOffsetMs: 0,
    },
    {
      sequence: 2,
      type: "tab_deselected",
      visibility: "hidden",
      reviewRunId: "review-run-real",
      captureSessionId: "capture-real",
      conversationId: "conversation-a",
      videoOffsetMs: 1000,
      hiddenState: "tab_deselected",
      factualConfirmation: {
        schemaVersion: 1,
        mechanism: "deselect_hosting_tab_factually",
        evidence: {
          observable: "host_tab_selection",
          observation:
            "selected tab changed away from the review tab and hidden transition was emitted",
        },
        independentObservable: true,
        confirmed: true,
        reviewRunId: "review-run-real",
        captureSessionId: "capture-real",
      },
    },
    {
      sequence: 3,
      type: "tab_reselected",
      visibility: "visible",
      reviewRunId: "review-run-real",
      captureSessionId: "capture-real",
      conversationId: "conversation-a",
      videoOffsetMs: 1700,
    },
    {
      sequence: 4,
      type: "capture_stopped",
      visibility: "visible",
      reviewRunId: "review-run-real",
      captureSessionId: "capture-real",
      conversationId: "conversation-a",
      videoOffsetMs: 2200,
    },
  ];
  writeFileSync(
    join(captureDir, "events.jsonl"),
    `${events.map((row) => JSON.stringify(row)).join("\n")}\n`,
  );
  const ownerManifest = {
    reviewRunId: "review-run-real",
    captureSessionId: "capture-real",
    ownerType: "review_run_execution",
    visualComponentOwnsCapture: false,
    viewIsConsumerOnly: true,
    ownerActive: false,
    stopReason: "complete_review_run",
    finalizedBeforeRemoval: true,
    checkpoints: {
      beforeHidden: {
        sequence: 1,
        videoOffsetMs: 500,
        frameMarker: 10,
        observedVisibility: "visible",
        artifactRefs: ["frames/index.jsonl"],
      },
      duringHidden: {
        sequence: 2,
        videoOffsetMs: 1200,
        frameMarker: 40,
        observedVisibility: "hidden",
        artifactRefs: ["frames/index.jsonl"],
      },
      afterHidden: {
        sequence: 3,
        videoOffsetMs: 1800,
        frameMarker: 70,
        observedVisibility: "visible",
        artifactRefs: ["frames/index.jsonl"],
      },
    },
  };
  writeFileSync(join(captureDir, "manifest.json"), JSON.stringify(ownerManifest));
  mkdirSync(join(captureDir, "packaged"), { recursive: true });
  writeFileSync(
    join(captureDir, "packaged", "production-manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      kind: "hidden-view-raw-capture-export",
      runId: "review-run-real",
      attemptId: "attempt-1",
      hiddenState: "tab_deselected",
      ownerManifest,
      productionEncodesVideo: false,
      probeSideOwnsEncoding: true,
    }),
  );
  return captureDir;
}

test("packages owner capture frames into a structurally valid hidden-view evidence scenario", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-hidden-package-"));
  cleanup.push(root);
  const captureDir = makeCapture(root);
  const outputDir = join(root, "packaged");
  const trace = join(root, "trace.jsonl");
  writeFileSync(trace, '{"action":"probe-controlled-transition"}\n');
  const scenario = packageHiddenViewScenario({
    captureDir,
    outputDir,
    hiddenState: "tab_deselected",
    runId: "review-run-real",
    attemptId: "attempt-1",
    tracePath: trace,
    stopContract,
  });
  expect(scenario.ownership.ownerActive).toBe(true);
  expect(scenario.hiddenTransition.captureContinuesWhileHidden).toBe(true);
  expect(scenario.stopContract).toMatchObject({ hiddenStateAloneStopsCapture: false });
  expect(scenario.stopContract.conversationSwitchWithinSameRunStopsCapture).toBeUndefined();
  expect(scenario.stopContract.measurementProvenance).toBeUndefined();
  expect(scenario.hiddenTransition.proofOutcome).toBe("proof_pass");
  expect(scenario.evidencePackage.ffprobeDurationSeconds).toBeGreaterThan(1.8);
  expect(existsSync(join(outputDir, "video.mp4"))).toBe(true);
  expect(existsSync(join(outputDir, "screenshot.png"))).toBe(true);

  expect(scenario.fixtureKind).toBe("positive_hidden_continuity");
});

test("fails closed instead of packaging forced container removal as proof", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-hidden-package-fail-"));
  cleanup.push(root);
  const captureDir = makeCapture(root);
  const manifest = JSON.parse(readFileSync(join(captureDir, "manifest.json"), "utf8"));
  manifest.stopReason = "container_removed";
  manifest.finalizedBeforeRemoval = false;
  writeFileSync(join(captureDir, "manifest.json"), JSON.stringify(manifest));
  const trace = join(root, "trace.jsonl");
  writeFileSync(trace, "{}\n");
  expect(() =>
    packageHiddenViewScenario({
      captureDir,
      outputDir: join(root, "out"),
      hiddenState: "tab_deselected",
      runId: "review-run-real",
      attemptId: "attempt-1",
      tracePath: trace,
      stopContract,
    }),
  ).toThrow("did not finalize");
});

test("fails closed when scenario provenance does not match the productive raw export", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-hidden-package-provenance-"));
  cleanup.push(root);
  const captureDir = makeCapture(root);
  const trace = join(root, "trace.jsonl");
  writeFileSync(trace, "{}\n");
  expect(() =>
    packageHiddenViewScenario({
      captureDir,
      outputDir: join(root, "out"),
      hiddenState: "tab_deselected",
      runId: "fabricated-run",
      attemptId: "attempt-1",
      tracePath: trace,
      stopContract,
    }),
  ).toThrow("runId does not match the productive raw export");
});

test("fails closed when the capture lacks the factual hidden transition being packaged", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-hidden-package-wrong-state-"));
  cleanup.push(root);
  const captureDir = makeCapture(root);
  const outputDir = join(root, "packaged");
  const productionPath = join(captureDir, "packaged", "production-manifest.json");
  const production = JSON.parse(readFileSync(productionPath, "utf8"));
  production.hiddenState = "window_minimized";
  writeFileSync(productionPath, JSON.stringify(production));
  const trace = join(root, "trace.jsonl");
  writeFileSync(trace, '{"action":"probe-controlled-transition"}\n');
  expect(() =>
    packageHiddenViewScenario({
      captureDir,
      outputDir,
      hiddenState: "window_minimized",
      runId: "review-run-real",
      attemptId: "attempt-1",
      tracePath: trace,
      stopContract,
    }),
  ).toThrow("exactly one matching factual hidden transition");
});

test("missing factual confirmation is infrastructure-inconclusive, never proof failure or pass", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-hidden-package-unconfirmed-"));
  cleanup.push(root);
  const captureDir = makeCapture(root);
  const events = readFileSync(join(captureDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  delete events[1].factualConfirmation;
  writeFileSync(
    join(captureDir, "events.jsonl"),
    `${events.map((row) => JSON.stringify(row)).join("\n")}\n`,
  );
  const trace = join(root, "trace.jsonl");
  writeFileSync(trace, '{"action":"probe-controlled-transition"}\n');
  try {
    packageHiddenViewScenario({
      captureDir,
      outputDir: join(root, "packaged"),
      hiddenState: "tab_deselected",
      runId: "review-run-real",
      attemptId: "attempt-1",
      tracePath: trace,
      stopContract,
    });
    expect.unreachable("unconfirmed transition must not package");
  } catch (error) {
    expect(error.proofOutcome).toBe("infrastructure_inconclusive");
    expect(error.message).toContain("lacks factual confirmation");
  }
});

test("measured discontinuity after confirmed transition is proof_failed", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-hidden-package-discontinuity-"));
  cleanup.push(root);
  const captureDir = makeCapture(root);
  const frames = readFileSync(join(captureDir, "frames", "index.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((frame) => frame.videoOffsetMs < 1000 || frame.videoOffsetMs > 1700);
  writeFileSync(
    join(captureDir, "frames", "index.jsonl"),
    `${frames.map((row) => JSON.stringify(row)).join("\n")}\n`,
  );
  const trace = join(root, "trace.jsonl");
  writeFileSync(trace, '{"action":"probe-controlled-transition"}\n');
  try {
    packageHiddenViewScenario({
      captureDir,
      outputDir: join(root, "packaged"),
      hiddenState: "tab_deselected",
      runId: "review-run-real",
      attemptId: "attempt-1",
      tracePath: trace,
      stopContract,
    });
    expect.unreachable("discontinuous capture must not package");
  } catch (error) {
    expect(error.proofOutcome).toBe("proof_failed");
    expect(error.message).toContain("capture continuity while hidden");
  }
});
