import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function requireNonEmpty(value: string | undefined, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} is required`);
  }
  return value;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readJsonLines(path: string): Array<Record<string, unknown>> {
  const text = readFileSync(path, "utf8").trim();
  return text.length === 0 ? [] : text.split("\n").map((line) => JSON.parse(line));
}

function copyMeasured(source: string, outputDirectory: string, relativePath: string) {
  const target = join(outputDirectory, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  return {
    path: relativePath,
    sha256: sha256File(target),
    sizeBytes: statSync(target).size,
    measuredAtExecution: true,
  };
}

/**
 * Production hidden-view finalizer. It never encodes video: production exports
 * only raw measured capture facts. Probe-side evidence tooling consumes the
 * exported frames/trace/stop contract and performs encoding/visual validation
 * in the controlled proof environment.
 */
export class ReviewRunHiddenViewRawFinalizer {
  constructor(
    private readonly input: {
      hiddenState: string;
      tracePath: string;
    },
  ) {
    requireNonEmpty(input.hiddenState, "hiddenState");
    requireNonEmpty(input.tracePath, "tracePath");
  }

  async finalize(input: {
    captureDirectory: string;
    outputDirectory: string;
    runId: string;
    attemptId: string;
  }): Promise<unknown> {
    const captureDirectory = resolve(input.captureDirectory);
    const outputDirectory = resolve(input.outputDirectory);
    mkdirSync(outputDirectory, { recursive: true });

    const ownerManifest = readJson(join(captureDirectory, "manifest.json")) as Record<
      string,
      unknown
    >;
    if (ownerManifest.finalizedBeforeRemoval !== true) {
      throw new Error("capture owner did not finalize artifacts before removal");
    }
    if (ownerManifest.stopReason === "container_removed") {
      throw new Error(
        "forced container removal cannot be exported as finalized hidden-view evidence input",
      );
    }
    const checkpoints = ownerManifest.checkpoints as Record<string, unknown> | undefined;
    for (const key of ["beforeHidden", "duringHidden", "afterHidden"]) {
      if (!checkpoints?.[key]) throw new Error(`capture checkpoint ${key} missing`);
    }

    const frameIndexPath = join(captureDirectory, "frames", "index.jsonl");
    const frames = readJsonLines(frameIndexPath);
    if (frames.length < 2) throw new Error("capture frame index must contain at least two frames");

    const artifacts: Array<Record<string, unknown>> = [];
    const add = (
      source: string,
      relativePath: string,
      artifactRef: string,
      kind: string,
      mediaType: string,
    ) => {
      artifacts.push({
        artifactRef,
        kind,
        mediaType,
        ...copyMeasured(source, outputDirectory, relativePath),
      });
    };

    add(
      frameIndexPath,
      "frames/index.jsonl",
      "raw-frame-index",
      "frame-index",
      "application/x-ndjson",
    );
    add(
      join(captureDirectory, "events.jsonl"),
      "events.jsonl",
      "raw-event-log",
      "event-log",
      "application/x-ndjson",
    );
    add(
      join(captureDirectory, "manifest.json"),
      "owner-manifest.json",
      "raw-owner-manifest",
      "owner-manifest",
      "application/json",
    );
    add(
      resolve(this.input.tracePath),
      "trace.jsonl",
      "raw-cdp-trace",
      "trace",
      "application/x-ndjson",
    );

    for (const [index, frame] of frames.entries()) {
      if (!Number.isInteger(frame.sequence) || (frame.sequence as number) <= 0) {
        throw new Error(`frames[${index}].sequence must be a positive integer`);
      }
      if (
        typeof frame.frame !== "string" ||
        frame.frame.length === 0 ||
        frame.frame.includes("/") ||
        frame.frame.includes("\\") ||
        frame.frame.includes("..")
      ) {
        throw new Error(`frames[${index}].frame must be a confined file name`);
      }
      if (typeof frame.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(frame.sha256)) {
        throw new Error(`frames[${index}].sha256 must be a measured SHA-256 digest`);
      }
      if (!Number.isSafeInteger(frame.sizeBytes) || (frame.sizeBytes as number) <= 0) {
        throw new Error(`frames[${index}].sizeBytes must be a positive measured size`);
      }
      const source = join(captureDirectory, "frames", frame.frame);
      if (!existsSync(source)) throw new Error(`capture frame ${frame.frame} missing`);
      const relativePath = `frames/${frame.frame}`;
      add(
        source,
        relativePath,
        `raw-frame-${String(frame.sequence).padStart(6, "0")}`,
        "frame",
        "image/png",
      );
      const exported = artifacts.at(-1);
      if (frame.sha256 !== exported?.sha256) {
        throw new Error(`capture frame ${frame.frame} hash diverges from its durable index`);
      }
      if (frame.sizeBytes !== exported?.sizeBytes) {
        throw new Error(`capture frame ${frame.frame} size diverges from its durable index`);
      }
    }

    const productionManifestPath = join(outputDirectory, "production-manifest.json");
    writeFileSync(
      productionManifestPath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          kind: "hidden-view-raw-capture-export",
          runId: input.runId,
          attemptId: input.attemptId,
          hiddenState: this.input.hiddenState,
          checkpoints,
          stopContract: {
            stopReason: ownerManifest.stopReason,
            finalizedBeforeRemoval: ownerManifest.finalizedBeforeRemoval,
            ownerActive: ownerManifest.ownerActive,
          },
          ownerManifest,
          productionEncodesVideo: false,
          probeSideOwnsEncoding: true,
        },
        null,
        2,
      )}\n`,
    );
    artifacts.push({
      artifactRef: "raw-production-manifest",
      kind: "manifest",
      mediaType: "application/json",
      path: "production-manifest.json",
      sha256: sha256File(productionManifestPath),
      sizeBytes: statSync(productionManifestPath).size,
      measuredAtExecution: true,
    });

    return {
      rawEvidencePackage: {
        schemaVersion: 1,
        kind: "hidden-view-raw-capture-export",
        runId: input.runId,
        attemptId: input.attemptId,
        hiddenState: this.input.hiddenState,
        productionEncodesVideo: false,
        probeSideOwnsEncoding: true,
        artifacts,
      },
    };
  }
}

export function createReviewRunHiddenViewRawFinalizer(input: {
  hiddenState: string;
  tracePath: string;
}): ReviewRunHiddenViewRawFinalizer {
  return new ReviewRunHiddenViewRawFinalizer(input);
}
