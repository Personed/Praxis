import type { DatabaseSync } from "node:sqlite";

import {
  cancelKiriRuntimeConsumer,
  type KiriEnsureReadyInput,
  type KiriRuntimeEvent,
  type KiriRuntimeOperation,
  readKiriRuntimeEvents,
  waitForKiriRuntimeReady,
} from "../kiri/runtime-reverse";
import {
  REVIEW_RUNTIME_INSTALLATION_ID,
  type ReviewRuntimeConfig,
  readReviewRuntimeConfig,
  reviewRuntimeInputFact,
} from "./review-runtime-config";
import {
  insertPendingReviewRuntimeProvenance,
  markReviewRuntimeLeaseCancelOutcome,
  markReviewRuntimePreparationFailed,
  markReviewRuntimeReady,
} from "./review-runtime-provenance-store";

export type ReviewRuntimeLease = {
  reviewRunId: string;
  consumerId: string;
  operationId: string;
  release(): Promise<void>;
};

export type ReviewRuntimePreparationFailure = {
  reviewRunId: string;
  consumerId: string;
  kind: string;
  detail: string;
};

export type ReviewRuntimeGateResult =
  | { status: "leased"; lease: ReviewRuntimeLease }
  | { status: "preparation_failed"; failure: ReviewRuntimePreparationFailure }
  | { status: "cancelled"; reviewRunId: string; consumerId: string };

export type ReviewRuntimeGateDeps = {
  readConfig(db?: DatabaseSync): ReviewRuntimeConfig;
  waitForRuntime(input: KiriEnsureReadyInput, signal?: AbortSignal): Promise<KiriRuntimeOperation>;
  cancelRuntimeConsumer: typeof cancelKiriRuntimeConsumer;
  readRuntimeEvents(operationId: string): Promise<KiriRuntimeEvent[]>;
};

function productionDeps(): ReviewRuntimeGateDeps {
  return {
    readConfig: (db) => readReviewRuntimeConfig(db),
    waitForRuntime: (input, signal) => waitForKiriRuntimeReady(input, signal),
    cancelRuntimeConsumer: cancelKiriRuntimeConsumer,
    readRuntimeEvents: (operationId) => readKiriRuntimeEvents(operationId),
  };
}

let testDepsOverride: Partial<ReviewRuntimeGateDeps> | undefined;

/** Test-only seam: replaces the production RuntimeManager bridge functions for
 * the gate paths used inside the runtime (which cannot inject deps per call,
 * because the gate is productive code rather than test setup). Pass undefined
 * to restore production behavior. */
export function setReviewRuntimeGateDepsForTests(
  deps: Partial<ReviewRuntimeGateDeps> | undefined,
): void {
  testDepsOverride = deps;
}

function eventPayload(payload: unknown): Record<string, unknown> {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : {};
}

function eventRef(event: KiriRuntimeEvent): Record<string, unknown> {
  return { sequence: event.sequence, type: event.type, createdAt: event.createdAt };
}

/** Whether the durable setting enables the runtime consumer gate. Default OFF. */
export function reviewRuntimeGateEnabled(
  db?: DatabaseSync,
  deps?: Partial<ReviewRuntimeGateDeps>,
): boolean {
  const readConfig =
    deps?.readConfig ??
    testDepsOverride?.readConfig ??
    ((database?: DatabaseSync) => readReviewRuntimeConfig(database));
  return readConfig(db).enabled;
}

/**
 * Acquire the runtime lease for one review execution. The pending provenance
 * row is persisted BEFORE any RuntimeManager mutation; the reviewer/model must
 * only execute after this returns `leased`. Any failure is fail-closed: the
 * row records `preparation_failure_kind` and the caller must settle the review
 * as infrastructure-failed without executing the reviewer, with no local
 * fallback and without turning the failure into review issues.
 */
export async function acquireReviewRuntimeLease(input: {
  reviewRunId: string;
  db?: DatabaseSync;
  deps?: Partial<ReviewRuntimeGateDeps>;
  signal?: AbortSignal;
}): Promise<ReviewRuntimeGateResult> {
  const deps = { ...productionDeps(), ...testDepsOverride, ...input.deps };
  const consumerId = `agent-review:${input.reviewRunId}`;
  const requestId = `agent-review-ready:${input.reviewRunId}`;
  // The pending row is persisted before ANY other step — including reading the
  // durable config — so a preparation attempt is always auditable, even when
  // the config itself is malformed.
  insertPendingReviewRuntimeProvenance({ reviewRunId: input.reviewRunId, consumerId }, input.db);

  const isCancelled = () => input.signal?.aborted === true;

  /** Best-effort lease cancellation for failure/cancellation paths that run
   * after an ensure_ready may already have been issued: the consumer lease
   * must never leak because preparation failed or the review was cancelled
   * mid-preparation. Never throws and never masks the originating outcome. */
  const bestEffortCancelLease = async (operationId?: string): Promise<void> => {
    let outcome: unknown;
    try {
      outcome = await deps.cancelRuntimeConsumer(consumerId);
    } catch (error) {
      outcome = {
        outcome: "release_error",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    let cancellationRefs: unknown[] = [];
    if (operationId !== undefined) {
      try {
        const settledEvents = await deps.readRuntimeEvents(operationId);
        cancellationRefs = settledEvents
          .filter((event) => {
            if (event.type !== "consumer.cancelled") return false;
            return eventPayload(event.payload).consumerId === consumerId;
          })
          .map(eventRef);
      } catch {
        // Event ref enrichment is best effort; the outcome itself is durable.
      }
    }
    try {
      markReviewRuntimeLeaseCancelOutcome(
        { reviewRunId: input.reviewRunId, outcome, runtimeEventRefs: cancellationRefs },
        input.db,
      );
    } catch {
      // Provenance persistence failure must not throw into the settle path.
    }
  };

  const cancelledResult = async (operationId?: string): Promise<ReviewRuntimeGateResult> => {
    // consumer_cancelled semantics: the user/product cancellation of the
    // review is propagated to the runtime lease before reporting.
    await bestEffortCancelLease(operationId);
    return { status: "cancelled", reviewRunId: input.reviewRunId, consumerId };
  };

  const fail = async (
    kind: string,
    detail: string,
    options: { afterEnsure: boolean; operationId?: string },
  ): Promise<ReviewRuntimeGateResult> => {
    try {
      markReviewRuntimePreparationFailed({ reviewRunId: input.reviewRunId, kind }, input.db);
    } catch {
      // Provenance failure never masks the preparation failure itself.
    }
    if (options.afterEnsure) await bestEffortCancelLease(options.operationId);
    return {
      status: "preparation_failed",
      failure: { reviewRunId: input.reviewRunId, consumerId, kind, detail },
    };
  };

  let config: ReviewRuntimeConfig;
  try {
    config = deps.readConfig(input.db);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return await fail("runtime_config_unreadable", detail, { afterEnsure: false });
  }

  let operation: KiriRuntimeOperation;
  try {
    operation = await deps.waitForRuntime(
      {
        ...reviewRuntimeInputFact(config),
        requestId,
        consumerId,
      },
      input.signal,
    );
  } catch (error) {
    if (isCancelled()) return await cancelledResult();
    const detail = error instanceof Error ? error.message : String(error);
    // The wait was attempted: an ensure_ready may already have been issued
    // before the failure, so the lease is cancelled best-effort.
    return await fail("runtime_readiness_unavailable", detail, { afterEnsure: true });
  }
  if (isCancelled()) return await cancelledResult(operation.operationId);
  if (operation.state !== "ready" || operation.stage !== "verify_capabilities") {
    return await fail(
      "runtime_readiness_not_ready",
      `operation state ${operation.state}/${operation.stage} is not ready/verify_capabilities`,
      { afterEnsure: true, operationId: operation.operationId },
    );
  }
  if (
    operation.installationId !== REVIEW_RUNTIME_INSTALLATION_ID ||
    operation.compatibleProfileKey !== config.compatibleProfileKey ||
    operation.ownership !== "managed"
  ) {
    return await fail(
      "runtime_readiness_fact_mismatch",
      "operation does not match the configured runtime input fact",
      { afterEnsure: true, operationId: operation.operationId },
    );
  }

  // RuntimeManager operations are shared and joinable: the factual admission
  // evidence is the event journal entry carrying this exact consumer/request.
  let events: KiriRuntimeEvent[];
  try {
    events = await deps.readRuntimeEvents(operation.operationId);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return await fail("runtime_events_unreadable", detail, {
      afterEnsure: true,
      operationId: operation.operationId,
    });
  }
  if (isCancelled()) return await cancelledResult(operation.operationId);
  const admissionEvent = events.find((event) => {
    if (event.type !== "ensure_ready.started" && event.type !== "ensure_ready.joined") return false;
    const payload = eventPayload(event.payload);
    return payload.consumerId === consumerId && payload.requestId === requestId;
  });
  if (!admissionEvent) {
    return await fail(
      "runtime_admission_event_missing",
      "no ensure_ready.started/joined event carries the exact review consumer/request",
      { afterEnsure: true, operationId: operation.operationId },
    );
  }

  try {
    markReviewRuntimeReady(
      {
        reviewRunId: input.reviewRunId,
        operationId: operation.operationId,
        artifactVersion: operation.artifactVersion ?? null,
        artifactDigest: operation.artifactDigest ?? null,
        manifestSelected: operation.manifestSelected ?? null,
        runtimeEventRefs: [eventRef(admissionEvent)],
        diagnosticRefs: (operation.diagnosticRefs as unknown[] | undefined) ?? [],
      },
      input.db,
    );
  } catch (error) {
    // Post-admission persistence failure: the lease already exists in the
    // RuntimeManager, so it must be cancelled best-effort inside the acquire —
    // the caller only sees preparation_failed and could never reach the lease.
    const detail = error instanceof Error ? error.message : String(error);
    return await fail("runtime_provenance_unwritable", detail, {
      afterEnsure: true,
      operationId: operation.operationId,
    });
  }
  if (isCancelled()) return await cancelledResult(operation.operationId);

  const lease: ReviewRuntimeLease = {
    reviewRunId: input.reviewRunId,
    consumerId,
    operationId: operation.operationId,
    release: async () => {
      await bestEffortCancelLease(operation.operationId);
    },
  };
  return { status: "leased", lease };
}
