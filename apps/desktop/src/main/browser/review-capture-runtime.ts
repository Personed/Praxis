import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { ReviewArtifactSource } from "../agent/review-artifact-checkpoints";
import type { ReviewArtifactImport, ReviewExecutionScope } from "../agent/review-execution-store";
import {
  cancelKiriRuntimeConsumer,
  type KiriEnsureReadyInput,
  type KiriRuntimeOperation,
  waitForKiriRuntimeReady,
} from "../kiri/runtime-reverse";
import {
  cancelReviewRunBrowserCapture,
  completeReviewRunBrowserCapture,
  startReviewRunBrowserCapture,
} from "./browser-service";
import { captureDirectory, reviewRunCaptureRegistry } from "./review-capture-owner";

export type ReviewCaptureExecution = {
  getRun(scope: ReviewExecutionScope): { executionStatus: string };
  startAttempt(scope: ReviewExecutionScope, input: { attemptId: string }): unknown;
  finishAttempt(scope: ReviewExecutionScope, attemptId: string, state: string): unknown;
};

export type HiddenViewArtifactFinalizer = {
  readonly scenarioId?: string;
  readonly capturePolicyId?: string;
  finalize(input: {
    captureDirectory: string;
    outputDirectory: string;
    runId: string;
    attemptId: string;
    tracePath?: string;
  }): Promise<unknown>;
};

export type ReviewArtifactImporter = {
  importArtifact(
    scope: ReviewExecutionScope,
    input: ReviewArtifactImport,
    source: ReviewArtifactSource,
    options: { maxBytes: number },
  ): Promise<unknown>;
};

type PackagedArtifact = {
  artifactRef: string;
  path: string;
  sha256: string;
  sizeBytes: number;
};

const packagedArtifactRoles = [
  ["video", "video", "video/mp4"],
  ["trace", "trace", "application/x-ndjson"],
  ["screenshot", "screenshot", "image/png"],
  ["eventLog", "event-log", "application/x-ndjson"],
  ["manifest", "manifest", "application/json"],
] as const;

function readPackagedArtifact(value: unknown, role: string): PackagedArtifact {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`hidden-view package is missing ${role}`);
  }
  const artifact = value as Record<string, unknown>;
  if (
    typeof artifact.artifactRef !== "string" ||
    artifact.artifactRef.length === 0 ||
    typeof artifact.path !== "string" ||
    artifact.path.length === 0 ||
    typeof artifact.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
    !Number.isSafeInteger(artifact.sizeBytes) ||
    (artifact.sizeBytes as number) <= 0
  ) {
    throw new Error(`hidden-view package has invalid ${role} metadata`);
  }
  if (
    artifact.path.startsWith("/") ||
    artifact.path.includes("\\") ||
    artifact.path.split(/[/]+/).includes("..")
  ) {
    throw new Error(`hidden-view package ${role} path escapes its output directory`);
  }
  return artifact as PackagedArtifact;
}

function readRawPackagedArtifact(
  value: unknown,
  index: number,
): PackagedArtifact & {
  kind: string;
  mediaType: string;
} {
  const artifact = readPackagedArtifact(value, `raw artifacts[${index}]`);
  const record = value as Record<string, unknown>;
  if (
    typeof record.kind !== "string" ||
    record.kind.length === 0 ||
    typeof record.mediaType !== "string" ||
    record.mediaType.length === 0
  ) {
    throw new Error(`hidden-view raw artifact ${index} has invalid kind/mediaType metadata`);
  }
  return { ...artifact, kind: record.kind, mediaType: record.mediaType };
}

async function containedPackageFile(
  outputDirectory: string,
  artifactPath: string,
): Promise<string> {
  const outputRoot = await realpath(outputDirectory);
  const requested = resolve(outputRoot, artifactPath);
  const candidate = await realpath(requested);
  const rel = relative(outputRoot, candidate);
  if (
    rel === "" ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    relative(requested, candidate) !== ""
  ) {
    throw new Error("hidden-view package artifact is indirect or escapes its output directory");
  }
  return candidate;
}

async function* readPackageFile(path: string, offset: number, signal?: AbortSignal) {
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    if (!(await file.stat()).isFile() || relative(path, await realpath(path)) !== "") {
      throw new Error("hidden-view package artifact is no longer a direct regular file");
    }
    yield* file.createReadStream({ start: offset, signal, autoClose: false });
  } finally {
    await file.close();
  }
}

type ActiveCapture = {
  scope: ReviewExecutionScope;
  runtimeOperation: KiriRuntimeOperation;
  attemptId: string;
  captureSessionId: string;
  consumerId: string;
  captureDirectory: string;
  finalizer?: HiddenViewArtifactFinalizer;
};

/**
 * Coordinates owner-separated capture with the ReviewRun execution lifecycle
 * and the RuntimeManager lease. It starts capture before browser mutation is
 * possible and finalizes capture before the runtime lease is released. This is
 * production lifecycle infrastructure only; probe execution and REV-003 proof
 * remain separate.
 */
export class ReviewRunCaptureCoordinator {
  private readonly active = new Map<string, ActiveCapture>();

  constructor(
    private readonly deps: {
      execution: ReviewCaptureExecution;
      waitForRuntime?: (input: KiriEnsureReadyInput) => Promise<KiriRuntimeOperation>;
      cancelRuntimeConsumer?: (consumerId: string) => Promise<unknown>;
      artifactStore?: ReviewArtifactImporter;
    },
  ) {}

  async begin(input: {
    scope: ReviewExecutionScope;
    attemptId: string;
    tabId: string;
    conversationId: string;
    captureRoot: string;
    runtime: Omit<KiriEnsureReadyInput, "requestId" | "consumerId">;
    finalizer?: HiddenViewArtifactFinalizer;
  }): Promise<{
    captureSessionId: string;
    captureDirectory: string;
    runtimeOperation: KiriRuntimeOperation;
  }> {
    const runId = input.scope.runId;
    if (this.active.has(runId)) throw new Error("ReviewRun capture is already active");
    if (input.finalizer && !this.deps.artifactStore) {
      throw new Error("hidden-view artifact finalization requires a ReviewArtifactStore");
    }
    if (this.deps.execution.getRun(input.scope).executionStatus !== "running") {
      throw new Error("ReviewRun capture requires a running ReviewRun");
    }

    const captureSessionId = randomUUID();
    const consumerId = `review-run-capture:${runId}:${input.attemptId}`;
    const directory = captureDirectory(input.captureRoot, runId, captureSessionId);
    let attemptStarted = false;
    let runtimeLeasePotentiallyAcquired = false;
    let captureStarted = false;

    try {
      this.deps.execution.startAttempt(input.scope, { attemptId: input.attemptId });
      attemptStarted = true;
      runtimeLeasePotentiallyAcquired = true;
      const runtime = await (this.deps.waitForRuntime ?? waitForKiriRuntimeReady)({
        ...input.runtime,
        requestId: `review-capture-ready-${runId}-${input.attemptId}`,
        consumerId,
      });
      if (runtime.state !== "ready") {
        throw new Error(`Kiri runtime is not ready for ReviewRun capture (state ${runtime.state})`);
      }
      captureStarted = true;
      startReviewRunBrowserCapture({
        tabId: input.tabId,
        reviewRunId: runId,
        captureSessionId,
        conversationId: input.conversationId,
        captureRoot: input.captureRoot,
      });
      this.active.set(runId, {
        scope: input.scope,
        runtimeOperation: runtime,
        attemptId: input.attemptId,
        captureSessionId,
        consumerId,
        captureDirectory: directory,
        ...(input.finalizer ? { finalizer: input.finalizer } : {}),
      });
      return { captureSessionId, captureDirectory: directory, runtimeOperation: runtime };
    } catch (error) {
      const cleanupErrors: unknown[] = [];
      const attemptCleanup = async (cleanup: () => Promise<unknown> | unknown): Promise<void> => {
        try {
          await cleanup();
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
      };
      if (captureStarted) {
        await attemptCleanup(() => cancelReviewRunBrowserCapture(runId));
      }
      if (runtimeLeasePotentiallyAcquired) {
        await attemptCleanup(() =>
          (this.deps.cancelRuntimeConsumer ?? cancelKiriRuntimeConsumer)(consumerId),
        );
      }
      if (attemptStarted) {
        await attemptCleanup(() =>
          this.deps.execution.finishAttempt(input.scope, input.attemptId, "failed"),
        );
      }
      if (cleanupErrors.length > 0) {
        console.warn(
          "[modus] ReviewRun capture cleanup was partial after begin failure.",
          cleanupErrors,
        );
      }
      throw error;
    }
  }

  recordConversationSwitch(reviewRunId: string, nextConversationId: string): void {
    this.requireActive(reviewRunId);
    reviewRunCaptureRegistry.recordConversationSwitch(reviewRunId, { nextConversationId });
  }

  async complete(reviewRunId: string): Promise<{
    captureDirectory: string;
    runtimeOperation: KiriRuntimeOperation;
    packageResult?: unknown;
    artifactReferences?: unknown[];
  }> {
    const capture = this.requireActive(reviewRunId);
    let packageResult: unknown;
    let artifactReferences: unknown[] | undefined;
    try {
      await completeReviewRunBrowserCapture(reviewRunId);
      if (capture.finalizer) {
        const outputDirectory = join(capture.captureDirectory, "packaged");
        packageResult = await capture.finalizer.finalize({
          captureDirectory: capture.captureDirectory,
          outputDirectory,
          runId: reviewRunId,
          attemptId: capture.attemptId,
        });
        artifactReferences = await this.importPackagedArtifacts(
          capture.scope,
          capture.attemptId,
          outputDirectory,
          packageResult,
          capture.finalizer,
        );
      }
      this.finishAttempt(capture.scope, capture.attemptId, "completed");
      return {
        captureDirectory: capture.captureDirectory,
        runtimeOperation: capture.runtimeOperation,
        ...(packageResult !== undefined ? { packageResult } : {}),
        ...(artifactReferences !== undefined ? { artifactReferences } : {}),
      };
    } catch (error) {
      this.finishAttempt(capture.scope, capture.attemptId, "failed");
      throw error;
    } finally {
      await this.cancelRuntime(capture.consumerId);
      this.active.delete(reviewRunId);
    }
  }

  async cancel(reviewRunId: string): Promise<void> {
    const capture = this.requireActive(reviewRunId);
    try {
      await cancelReviewRunBrowserCapture(reviewRunId);
      this.finishAttempt(capture.scope, capture.attemptId, "cancelled");
    } finally {
      await this.cancelRuntime(capture.consumerId);
      this.active.delete(reviewRunId);
    }
  }

  private async importPackagedArtifacts(
    scope: ReviewExecutionScope,
    attemptId: string,
    outputDirectory: string,
    packageResult: unknown,
    provenance: Pick<HiddenViewArtifactFinalizer, "scenarioId" | "capturePolicyId">,
  ): Promise<unknown[]> {
    if (!this.deps.artifactStore) {
      throw new Error("hidden-view artifact import requires a ReviewArtifactStore");
    }
    const evidencePackage = (packageResult as { evidencePackage?: unknown } | null)
      ?.evidencePackage;
    const hasRawArtifacts =
      (packageResult as { rawEvidencePackage?: { artifacts?: unknown } } | null)?.rawEvidencePackage
        ?.artifacts !== undefined;
    if (
      !hasRawArtifacts &&
      (!evidencePackage || typeof evidencePackage !== "object" || Array.isArray(evidencePackage))
    ) {
      throw new Error("hidden-view finalizer did not produce an evidencePackage");
    }
    const candidates: Array<{ artifact: PackagedArtifact; kind: string; mediaType: string }> = [];
    const rawArtifacts = (packageResult as { rawEvidencePackage?: { artifacts?: unknown } } | null)
      ?.rawEvidencePackage?.artifacts;
    if (rawArtifacts !== undefined) {
      if (!Array.isArray(rawArtifacts) || rawArtifacts.length === 0) {
        throw new Error("hidden-view raw finalizer did not produce raw artifacts");
      }
      for (const [index, value] of rawArtifacts.entries()) {
        const artifact = readRawPackagedArtifact(value, index);
        candidates.push({ artifact, kind: artifact.kind, mediaType: artifact.mediaType });
      }
      const rawKinds = new Set(candidates.map((candidate) => candidate.kind));
      for (const required of ["frame-index", "event-log", "owner-manifest", "trace", "manifest"]) {
        if (!rawKinds.has(required)) {
          throw new Error(`hidden-view raw package is missing ${required}`);
        }
      }
      if (!rawKinds.has("frame")) {
        throw new Error("hidden-view raw package is missing frame artifacts");
      }
    } else {
      for (const [role, kind, mediaType] of packagedArtifactRoles) {
        candidates.push({
          artifact: readPackagedArtifact((evidencePackage as Record<string, unknown>)[role], role),
          kind,
          mediaType,
        });
      }
    }

    const prepared: Array<{
      artifact: PackagedArtifact;
      path: string;
      kind: string;
      mediaType: string;
    }> = [];
    const seen = new Set<string>();
    const seenPaths = new Set<string>();
    for (const candidate of candidates) {
      const { artifact, kind, mediaType } = candidate;
      if (seen.has(artifact.artifactRef)) {
        throw new Error(`duplicate hidden-view artifact ref ${artifact.artifactRef}`);
      }
      if (seenPaths.has(artifact.path)) {
        throw new Error(`duplicate hidden-view artifact path ${artifact.path}`);
      }
      seen.add(artifact.artifactRef);
      seenPaths.add(artifact.path);
      prepared.push({
        artifact,
        path: await containedPackageFile(outputDirectory, artifact.path),
        kind,
        mediaType,
      });
    }

    const refs: unknown[] = [];
    const failures: unknown[] = [];
    for (const { artifact, path, kind, mediaType } of prepared) {
      try {
        refs.push(
          await this.deps.artifactStore.importArtifact(
            scope,
            {
              artifactId: artifact.artifactRef,
              attemptId,
              kind,
              mediaType,
              sizeBytes: artifact.sizeBytes,
              sha256: artifact.sha256,
              completeness: "complete",
              scenarioId: provenance.scenarioId ?? null,
              capturePolicyId: provenance.capturePolicyId ?? null,
            },
            (offset, signal) => readPackageFile(path, offset, signal),
            { maxBytes: artifact.sizeBytes },
          ),
        );
      } catch (error) {
        // Finish collecting independent evidence before reporting incomplete capture.
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(
        failures,
        `${failures.length} review artifacts could not be imported`,
      );
    }
    return refs;
  }

  private requireActive(reviewRunId: string): ActiveCapture {
    const capture = this.active.get(reviewRunId);
    if (!capture) throw new Error("ReviewRun capture is not active");
    return capture;
  }

  private finishAttempt(scope: ReviewExecutionScope, attemptId: string, state: string): void {
    try {
      this.deps.execution.finishAttempt(scope, attemptId, state);
    } catch (error) {
      console.warn("[modus] Could not settle ReviewRun capture attempt.", error);
    }
  }

  private async cancelRuntime(consumerId: string): Promise<void> {
    await (this.deps.cancelRuntimeConsumer ?? cancelKiriRuntimeConsumer)(consumerId).catch(
      (error) => {
        console.warn("[modus] Could not release ReviewRun capture runtime lease.", error);
      },
    );
  }
}
