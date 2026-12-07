import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { ReviewRunHiddenViewRawFinalizer } from "./review-hidden-view-raw-finalizer";

function writeCapture(
  root: string,
  options: { mutateManifest?: (manifest: { stopReason: string }) => void } = {},
) {
  const captureDirectory = join(root, "capture");
  mkdirSync(join(captureDirectory, "frames"), { recursive: true });
  const frames = [Buffer.from("frame-one"), Buffer.from("frame-two")];
  const index = frames
    .map((frame, index) => {
      const name = `${String(index + 1).padStart(6, "0")}.png`;
      writeFileSync(join(captureDirectory, "frames", name), frame);
      return {
        frame: name,
        sha256: createHash("sha256").update(frame).digest("hex"),
        sizeBytes: frame.length,
        sequence: index + 1,
        videoOffsetMs: index * 100,
      };
    })
    .map((entry) => JSON.stringify(entry))
    .join("\n");
  writeFileSync(join(captureDirectory, "frames", "index.jsonl"), `${index}\n`);
  writeFileSync(
    join(captureDirectory, "events.jsonl"),
    `${JSON.stringify({ sequence: 1, type: "capture_started" })}\n`,
  );
  const manifest = {
    schemaVersion: 1,
    reviewRunId: "review-run-1",
    captureSessionId: "capture-1",
    finalizedBeforeRemoval: true,
    ownerActive: false,
    stopReason: "complete_review_run",
    checkpoints: {
      beforeHidden: { frameMarker: 1 },
      duringHidden: { frameMarker: 2 },
      afterHidden: { frameMarker: 3 },
    },
  };
  options.mutateManifest?.(manifest);
  writeFileSync(join(captureDirectory, "manifest.json"), `${JSON.stringify(manifest)}\n`);
  return captureDirectory;
}

function finalizer(root: string) {
  const tracePath = join(root, "trace.jsonl");
  writeFileSync(tracePath, `${JSON.stringify({ type: "cdp" })}\n`);
  return new ReviewRunHiddenViewRawFinalizer({
    hiddenState: "window_minimized",
    tracePath,
  });
}

describe("ReviewRunHiddenViewRawFinalizer", () => {
  it("exports raw measured capture artifacts without encoding video", async () => {
    const root = mkdtempSync(join(tmpdir(), "hidden-raw-finalizer-"));
    const captureDirectory = writeCapture(root);
    const outputDirectory = join(root, "packaged");

    const capture = finalizer(root);
    const trace = '{"type":"cdp"}\n'.repeat(100_000);
    writeFileSync(join(root, "trace.jsonl"), trace);
    expect(capture).toMatchObject({
      scenarioId: "window_minimized",
      capturePolicyId: "rev003-hidden-view-raw-v1",
    });
    const result = (await capture.finalize({
      captureDirectory,
      outputDirectory,
      runId: "review-run-1",
      attemptId: "attempt-1",
    })) as {
      rawEvidencePackage: {
        productionEncodesVideo: boolean;
        probeSideOwnsEncoding: boolean;
        artifacts: Array<{ kind: string; sizeBytes: number; sha256: string }>;
      };
    };

    expect(result.rawEvidencePackage.productionEncodesVideo).toBe(false);
    expect(result.rawEvidencePackage.probeSideOwnsEncoding).toBe(true);
    const artifacts = result.rawEvidencePackage.artifacts;
    expect(artifacts.map((artifact) => artifact.kind)).toEqual([
      "frame-index",
      "event-log",
      "owner-manifest",
      "trace",
      "frame",
      "frame",
      "manifest",
    ]);
    expect(artifacts.every((artifact) => artifact.sizeBytes > 0)).toBe(true);
    expect(artifacts.every((artifact) => /^[a-f0-9]{64}$/.test(artifact.sha256))).toBe(true);
    expect(artifacts.find((artifact) => artifact.kind === "trace")).toMatchObject({
      sha256: createHash("sha256").update(trace).digest("hex"),
      sizeBytes: Buffer.byteLength(trace),
    });
    const productionManifest = JSON.parse(
      readFileSync(join(outputDirectory, "production-manifest.json"), "utf8"),
    );
    expect(productionManifest.stopContract).toEqual({
      stopReason: "complete_review_run",
      finalizedBeforeRemoval: true,
      ownerActive: false,
    });
  });

  it("rejects frame index paths that escape the frames directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "hidden-raw-path-"));
    const captureDirectory = writeCapture(root);
    const indexPath = join(captureDirectory, "frames", "index.jsonl");
    const lines = readFileSync(indexPath, "utf8").trim().split("\n");
    const escaped = JSON.parse(lines[0] ?? "");
    escaped.frame = "../outside.png";
    writeFileSync(indexPath, `${JSON.stringify(escaped)}\n${lines.slice(1).join("\n")}\n`);

    await expect(
      finalizer(root).finalize({
        captureDirectory,
        outputDirectory: join(root, "packaged"),
        runId: "review-run-1",
        attemptId: "attempt-1",
      }),
    ).rejects.toThrow("confined file name");
  });

  it("refuses forced container removal as finalized raw evidence input", async () => {
    const root = mkdtempSync(join(tmpdir(), "hidden-raw-negative-"));
    const captureDirectory = writeCapture(root, {
      mutateManifest: (manifest) => {
        manifest.stopReason = "container_removed";
      },
    });

    await expect(
      finalizer(root).finalize({
        captureDirectory,
        outputDirectory: join(root, "packaged"),
        runId: "review-run-1",
        attemptId: "attempt-1",
      }),
    ).rejects.toThrow("forced container removal");
  });
});
