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
  | { status: "preparation_failed"; failure: ReviewRuntimePreparationFailure };

export type ReviewRuntimeGateDeps = {
  readConfig(db?: DatabaseSync): ReviewRuntimeConfig;
  waitForRuntime(input: KiriEnsureReadyInput): Promise<KiriRuntimeOperation>;
  cancelRuntimeConsumer: typeof cancelKiriRuntimeConsumer;
  readRuntimeEvents(operationId: string): Promise<KiriRuntimeEvent[]>;
};

function productionDeps(): ReviewRuntimeGateDeps {
  return {
    readConfig: (db) => readReviewRuntimeConfig(db),
    waitForRuntime: (input) => waitForKiriRuntimeReady(input),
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
}): Promise<ReviewRuntimeGateResult> {
  const deps = { ...productionDeps(), ...testDepsOverride, ...input.deps };
  const config = deps.readConfig(input.db);
  const consumerId = `agent-review:${input.reviewRunId}`;
  const requestId = `agent-review-ready:${input.reviewRunId}`;
  insertPendingReviewRuntimeProvenance({ reviewRunId: input.reviewRunId, consumerId }, input.db);

  const fail = (kind: string, detail: string): ReviewRuntimeGateResult => {
    try {
      markReviewRuntimePreparationFailed({ reviewRunId: input.reviewRunId, kind }, input.db);
    } catch {
      // Provenance failure never masks the preparation failure itself.
    }
    return {
      status: "preparation_failed",
      failure: { reviewRunId: input.reviewRunId, consumerId, kind, detail },
    };
  };

  let operation: KiriRuntimeOperation;
  try {
    operation = await deps.waitForRuntime({
      ...reviewRuntimeInputFact(config),
      requestId,
      consumerId,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return fail("runtime_readiness_unavailable", detail);
  }
  if (operation.state !== "ready" || operation.stage !== "verify_capabilities") {
    return fail(
      "runtime_readiness_not_ready",
      `operation state ${operation.state}/${operation.stage} is not ready/verify_capabilities`,
    );
  }
  if (
    operation.installationId !== REVIEW_RUNTIME_INSTALLATION_ID ||
    operation.compatibleProfileKey !== config.compatibleProfileKey ||
    operation.ownership !== "managed"
  ) {
    return fail(
      "runtime_readiness_fact_mismatch",
      "operation does not match the configured runtime input fact",
    );
  }

  // RuntimeManager operations are shared and joinable: the factual admission
  // evidence is the event journal entry carrying this exact consumer/request.
  let events: KiriRuntimeEvent[];
  try {
    events = await deps.readRuntimeEvents(operation.operationId);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return fail("runtime_events_unreadable", detail);
  }
  const admissionEvent = events.find((event) => {
    if (event.type !== "ensure_ready.started" && event.type !== "ensure_ready.joined") return false;
    const payload = eventPayload(event.payload);
    return payload.consumerId === consumerId && payload.requestId === requestId;
  });
  if (!admissionEvent) {
    return fail(
      "runtime_admission_event_missing",
      "no ensure_ready.started/joined event carries the exact review consumer/request",
    );
  }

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

  const lease: ReviewRuntimeLease = {
    reviewRunId: input.reviewRunId,
    consumerId,
    operationId: operation.operationId,
    release: async () => {
      let outcome: unknown;
      let cancellationFailure: unknown;
      try {
        outcome = await deps.cancelRuntimeConsumer(consumerId);
      } catch (error) {
        cancellationFailure = error instanceof Error ? error.message : String(error);
        outcome = { outcome: "release_error", detail: cancellationFailure };
      }
      let cancellationRefs: unknown[] = [];
      try {
        const settledEvents = await deps.readRuntimeEvents(operation.operationId);
        cancellationRefs = settledEvents
          .filter((event) => {
            if (event.type !== "consumer.cancelled") return false;
            return eventPayload(event.payload).consumerId === consumerId;
          })
          .map(eventRef);
      } catch {
        // Event ref enrichment is best effort; the outcome itself is durable.
      }
      try {
        markReviewRuntimeLeaseCancelOutcome(
          { reviewRunId: input.reviewRunId, outcome, runtimeEventRefs: cancellationRefs },
          input.db,
        );
      } catch {
        // Provenance persistence failure must not throw into the settle path.
      }
    },
  };
  return { status: "leased", lease };
}
