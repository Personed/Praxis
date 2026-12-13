import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

async function measureFile(path: string): Promise<{ sha256: string; sizeBytes: number }> {
  const hash = createHash("sha256");
  let sizeBytes = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    sizeBytes += chunk.length;
  }
  return { sha256: hash.digest("hex"), sizeBytes };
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

async function copyMeasured(source: string, outputDirectory: string, relativePath: string) {
  const target = join(outputDirectory, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  await copyFile(source, target);
  return {
    path: relativePath,
    ...(await measureFile(target)),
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
  readonly capturePolicyId = "rev003-hidden-view-raw-v1";
  readonly scenarioId: string;

  constructor(
    private readonly input: {
      hiddenState: string;
      tracePath: string;
    },
  ) {
    this.scenarioId = requireNonEmpty(input.hiddenState, "hiddenState");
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

    // Artifact identity must be unique per run/attempt/capture, not just per
    // logical role: review_artifacts.id is a global primary key and byte-
    // identical frames across scenarios are the common case (same marker
    // sequence), so role-only refs collide across runs with "unavailable in
    // the requested scope". The namespace is deterministic from the execution
    // — no randomness — so a repeated same-run import stays idempotent
    // through the artifact store's existing conflict path, while distinct
    // runs/attempts keep independent provenance. Role, path, hash, media type
    // and measured content are unchanged.
    const captureSessionId = requireNonEmpty(
      typeof ownerManifest.captureSessionId === "string"
        ? (ownerManifest.captureSessionId as string)
        : undefined,
      "owner manifest captureSessionId",
    );
    const artifactNamespace = `${input.runId}/${input.attemptId}/${captureSessionId}`;
    const scopedRef = (role: string): string => `${artifactNamespace}/${role}`;

    const frameIndexPath = join(captureDirectory, "frames", "index.jsonl");
    const frames = readJsonLines(frameIndexPath);
    if (frames.length < 2) throw new Error("capture frame index must contain at least two frames");

    const artifacts: Array<Record<string, unknown>> = [];
    const add = async (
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
        ...(await copyMeasured(source, outputDirectory, relativePath)),
      });
    };

    await add(
      frameIndexPath,
      "frames/index.jsonl",
      scopedRef("raw-frame-index"),
      "frame-index",
      "application/x-ndjson",
    );
    await add(
      join(captureDirectory, "events.jsonl"),
      "events.jsonl",
      scopedRef("raw-event-log"),
      "event-log",
      "application/x-ndjson",
    );
    await add(
      join(captureDirectory, "manifest.json"),
      "owner-manifest.json",
      scopedRef("raw-owner-manifest"),
      "owner-manifest",
      "application/json",
    );
    await add(
      resolve(this.input.tracePath),
      "trace.jsonl",
      scopedRef("raw-cdp-trace"),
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
      await add(
        source,
        relativePath,
        scopedRef(`raw-frame-${String(frame.sequence).padStart(6, "0")}`),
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
      artifactRef: scopedRef("raw-production-manifest"),
      kind: "manifest",
      mediaType: "application/json",
      path: "production-manifest.json",
      ...(await measureFile(productionManifestPath)),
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
