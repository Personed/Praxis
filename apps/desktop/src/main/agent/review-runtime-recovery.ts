import type { DatabaseSync } from "node:sqlite";
import { getDatabase } from "../db/database";
import { pendingRuntimeLeaseSql } from "../db/review-runtime-provenance-schema";
import {
  cancelKiriRuntimeConsumer,
  getKiriRuntimeOperation,
  type KiriRuntimeEvent,
  readKiriRuntimeEvents,
} from "../kiri/runtime-reverse";
import { markReviewRuntimeLeaseCancelOutcome } from "./review-runtime-provenance-store";

/**
 * Boot/crash reconciliation of RuntimeManager consumer leases with durable
 * provenance rows. When the sidecar dies after a review acquired a lease, the
 * in-process `finally` release never runs; this scanner reconciles those
 * leases at the next boot — lease/provenance reconciliation only, never
 * replay of reviewer/model workload. It does not depend on the durable
 * Kiri-enabled config: a lease created while the gate was enabled is owed
 * reconciliation even if the config is later disabled/absent/malformed.
 */

const RECOVERY_PAGE_SIZE = 50;
const RECOVERY_MAX_ROWS = 200;
const RECOVERY_RPC_TIMEOUT_MS = 5_000;
const RECOVERY_SCAN_DEADLINE_MS = 30_000;
const RELEASE_ERROR_DETAIL_MAX = 500;

export type ReviewRuntimeRecoveryDeps = {
  cancelRuntimeConsumer: typeof cancelKiriRuntimeConsumer;
  readRuntimeEvents: typeof readKiriRuntimeEvents;
  getRuntimeOperation: typeof getKiriRuntimeOperation;
};

function productionDeps(): ReviewRuntimeRecoveryDeps {
  return {
    cancelRuntimeConsumer: cancelKiriRuntimeConsumer,
    readRuntimeEvents: readKiriRuntimeEvents,
    getRuntimeOperation: getKiriRuntimeOperation,
  };
}

let testDepsOverride: Partial<ReviewRuntimeRecoveryDeps> | undefined;

/** Test-only seam mirroring the runtime consumer gate seam. */
export function setReviewRuntimeRecoveryDepsForTests(
  deps: Partial<ReviewRuntimeRecoveryDeps> | undefined,
): void {
  testDepsOverride = deps;
}

export type ReviewRuntimeRecoveryAnomaly = {
  reviewId: string;
  kind:
    | "persist_failed"
    | "scan_row_error"
    | "uncertain_owner"
    | "scan_deadline_exceeded"
    | "scan_row_limit"
    | "release_pending";
  detail: string;
};

export type ReviewRuntimeRecoveryResult = {
  scanned: number;
  /** Terminal decisions only. outcome_unknown is terminal but is not a positive confirmation. */
  reconciled: number;
  /** Successfully recorded but still eligible for retry. */
  retryPending: number;
  skippedTerminal: number;
  skippedOwnerAlive: number;
  uncertainOwner: number;
  failed: number;
  residual: number;
  /** Bounded audit trail of failures/anomalies — populated whenever failed,
   * uncertainOwner or residual is positive. */
  anomalies: ReviewRuntimeRecoveryAnomaly[];
};

const RECOVERY_ANOMALY_LIMIT = 100;

type ProvenanceScanRow = {
  reviewId: string;
  consumerId: string;
  operationId: string | null;
};

// Known limitation: pid reuse. A recycled pid can make a dead owner look
// alive — the lease is then conservatively left untouched (never a wrongful
// cancellation), and the row is revisited at every boot. The inverse (live
// owner misread as dead) is not possible through kill(pid, 0) semantics.
function ownerIsAbsent(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

function eventPayload(payload: unknown): Record<string, unknown> {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : {};
}

function eventRef(event: KiriRuntimeEvent): Record<string, unknown> {
  return { sequence: event.sequence, type: event.type, createdAt: event.createdAt };
}

type OutcomeClassification = { kind: "terminal" } | { kind: "uncertain" };

/** Tolerant per-row classification: a malformed lease_cancel_outcome_json must
 * never abort the whole scan — the row is uncertain and therefore eligible. */
function classifyOutcome(rawJson: string): OutcomeClassification {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { kind: "uncertain" };
  }
  if (parsed === null || parsed === undefined) return { kind: "uncertain" };
  if (typeof parsed !== "object") return { kind: "uncertain" };
  const outcome = (parsed as Record<string, unknown>).outcome;
  if (outcome === "confirmed_cancelled" || outcome === "outcome_unknown") {
    return { kind: "terminal" };
  }
  // release_error, missing/unknown shapes: still uncertain — eligible.
  return { kind: "uncertain" };
}

function boundedDetail(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return detail.length > RELEASE_ERROR_DETAIL_MAX
    ? `${detail.slice(0, RELEASE_ERROR_DETAIL_MAX)}…`
    : detail;
}

function abortAfter(ms: number): AbortSignal {
  return AbortSignal.timeout(ms);
}

/** Every RPC inside the scan is bounded by BOTH the per-RPC timeout and the
 * remaining scan deadline — the total boot scan can never exceed it. */
function boundedSignal(perRpcMs: number, deadlineEpochMs: number): AbortSignal {
  const remainingMs = Math.max(1, deadlineEpochMs - Date.now());
  return abortAfter(Math.min(perRpcMs, remainingMs));
}

/** Factually settled RuntimeManager operation states. Fail-closed whitelist:
 * only states whose shared-install dimension is resolved allow a vacuous
 * confirmed to stand. Unknown/new/null states never do. */
const SETTLED_OPERATION_STATES = new Set([
  "ready",
  "failed",
  "cancelled",
  "needs_system_action",
  "reboot_required",
]);

/**
 * Reconcile one provenance row's lease. Returns true when the row converged
 * to a persisted terminal-or-error outcome, false when persistence failed or
 * the row must stay eligible without mutation.
 */
function deriveOutcomeFromCancellationEvent(
  row: ProvenanceScanRow,
  payload: Record<string, unknown>,
): { outcome?: Record<string, unknown>; error?: string } {
  if (typeof payload.stopSharedInstallation !== "boolean") {
    return {
      error:
        "consumer.cancelled event payload missing factual stopSharedInstallation; cannot derive outcome without guessing",
    };
  }
  const stopSharedInstallation = payload.stopSharedInstallation;
  // Strictly factual derivation: outcome_unknown when the shared installation
  // stop is uncertain, confirmed_cancelled only when the event itself reports
  // no shared-stop uncertainty. Never promoted.
  return {
    outcome: {
      outcome: stopSharedInstallation ? "outcome_unknown" : "confirmed_cancelled",
      consumerId: row.consumerId,
      ...(row.operationId !== null ? { operationId: row.operationId } : {}),
      cancelIntentPersisted: true,
      stopSharedInstallation,
      observedCancellation: !stopSharedInstallation,
      automaticCleanupReplayAllowed: false as const,
    },
  };
}

function cancellationEvents(events: KiriRuntimeEvent[], consumerId: string): KiriRuntimeEvent[] {
  return events.filter((event) => {
    if (event.type !== "consumer.cancelled") return false;
    return eventPayload(event.payload).consumerId === consumerId;
  });
}

function isVacuousConfirmed(outcome: unknown): boolean {
  if (typeof outcome !== "object" || outcome === null) return false;
  const record = outcome as Record<string, unknown>;
  // A vacuous confirmed proves only that no active lease existed for the
  // consumer in that call — it says nothing about the outcome of any earlier
  // cancellation or the shared-install dimension.
  return (
    record.outcome === "confirmed_cancelled" &&
    record.stopSharedInstallation === false &&
    record.cancelIntentPersisted === false
  );
}

async function reconcileRow(
  row: ProvenanceScanRow,
  db: DatabaseSync,
  deps: ReviewRuntimeRecoveryDeps,
  deadlineEpochMs: number,
): Promise<"reconciled" | "pending" | "failed"> {
  let eventsReadError: string | null = null;

  // Read RuntimeManager events BEFORE any mutation when the operation is
  // known: a consumer.cancelled already persisted means no second
  // cancellation may be emitted — provenance reconciles from the fact.
  if (row.operationId !== null) {
    try {
      const events = await deps.readRuntimeEvents(
        row.operationId,
        0,
        boundedSignal(RECOVERY_RPC_TIMEOUT_MS, deadlineEpochMs),
      );
      const cancellations = cancellationEvents(events, row.consumerId);
      if (cancellations.length > 0) {
        const derived = deriveOutcomeFromCancellationEvent(
          row,
          eventPayload(cancellations[0]?.payload),
        );
        if (derived.error !== undefined) {
          return persistOutcome(row, db, { outcome: "release_error", detail: derived.error });
        }
        return persistOutcome(row, db, derived.outcome, cancellations.map(eventRef));
      }
    } catch (error) {
      // Events unreadable: the read exists to avoid a redundant mutation when
      // evidence exists, but its failure must NOT block the cancellation —
      // cancelConsumer is idempotent-safe/no-op for an already-cancelled
      // lease by RuntimeManager contract. The read error is recorded
      // separately as a local diagnostic inside the persisted outcome.
      eventsReadError = boundedDetail(error);
    }
  }

  // No persisted cancellation evidence (or no operationId — ensure_ready may
  // already have been emitted, so the lease must still be cancelled).
  let outcome: unknown;
  try {
    outcome = await deps.cancelRuntimeConsumer(
      row.consumerId,
      boundedSignal(RECOVERY_RPC_TIMEOUT_MS, deadlineEpochMs),
    );
  } catch (error) {
    return persistOutcome(row, db, {
      outcome: "release_error",
      detail: boundedDetail(error),
      ...(eventsReadError !== null ? { eventsReadError } : {}),
    });
  }

  const outcomeOperationId =
    row.operationId ??
    (typeof outcome === "object" && outcome !== null
      ? ((outcome as Record<string, unknown>).operationId as string | undefined)
      : undefined);
  const operationIdKnown = typeof outcomeOperationId === "string" && outcomeOperationId.length > 0;

  if (eventsReadError === null) {
    // Events were readable before the cancel: enrich with factual
    // consumer.cancelled refs — best effort, never blocking the outcome.
    let cancellationRefs: unknown[] = [];
    if (operationIdKnown) {
      try {
        const events = await deps.readRuntimeEvents(
          outcomeOperationId as string,
          0,
          boundedSignal(RECOVERY_RPC_TIMEOUT_MS, deadlineEpochMs),
        );
        cancellationRefs = cancellationEvents(events, row.consumerId).map(eventRef);
      } catch {
        // Ref enrichment is best effort; the outcome itself is durable.
      }
    }
    return persistOutcome(row, db, outcome, cancellationRefs);
  }

  // Events-unreadable edge: re-read events ONCE within the same bound after
  // the cancel. A consumer.cancelled found now reconciles by the fact itself.
  if (operationIdKnown) {
    try {
      const events = await deps.readRuntimeEvents(
        outcomeOperationId as string,
        0,
        boundedSignal(RECOVERY_RPC_TIMEOUT_MS, deadlineEpochMs),
      );
      const cancellations = cancellationEvents(events, row.consumerId);
      if (cancellations.length > 0) {
        const derived = deriveOutcomeFromCancellationEvent(
          row,
          eventPayload(cancellations[0]?.payload),
        );
        if (derived.outcome !== undefined) {
          return persistOutcome(
            row,
            db,
            { ...derived.outcome, eventsReadError },
            cancellations.map(eventRef),
          );
        }
      }
    } catch {
      // Still unreadable — fall through to the operation-state diagnostic.
    }
  }

  if (!isVacuousConfirmed(outcome)) {
    // The outcome is factual from this call's own cancellation execution —
    // the events diagnostic is ancillary.
    return persistOutcome(
      row,
      db,
      typeof outcome === "object" && outcome !== null
        ? { ...(outcome as Record<string, unknown>), eventsReadError }
        : outcome,
    );
  }

  // Vacuous confirmed + events unreadable: the cancel proves only that no
  // active lease existed in this call. The shared-install dimension is
  // assessed through the operation state as a diagnostic auxiliary.
  let operationStateDetail = "operation state unreadable";
  if (operationIdKnown) {
    try {
      const operation = await deps.getRuntimeOperation(
        outcomeOperationId as string,
        boundedSignal(RECOVERY_RPC_TIMEOUT_MS, deadlineEpochMs),
      );
      const state =
        operation !== null && typeof operation.state === "string" ? operation.state : "unknown";
      if (SETTLED_OPERATION_STATES.has(state)) {
        // Explicitly settled operation state (fail-closed whitelist): no
        // unresolved shared-install uncertainty — the vacuous confirmed may
        // stand as the factual outcome, with the read error as diagnostic.
        // null/absent/unknown/new states NEVER pass this gate.
        return persistOutcome(
          row,
          db,
          typeof outcome === "object" && outcome !== null
            ? { ...(outcome as Record<string, unknown>), eventsReadError }
            : outcome,
        );
      }
      operationStateDetail = `operation state ${state} leaves the shared-install dimension unresolved`;
    } catch (error) {
      operationStateDetail = `operation state unreadable: ${boundedDetail(error)}`;
    }
  } else {
    operationStateDetail = "no operation known to assess the shared-install dimension";
  }

  // Ambiguity unresolved: never persist the vacuous confirmed as final fact.
  // The local uncertainty is explicit/auditable and NOT terminal for the
  // lease — the row stays eligible for a later boot.
  return persistOutcome(row, db, {
    outcome: "reconciliation_uncertain",
    detail: `vacuous confirmed_cancelled with unreadable events; ${operationStateDetail}`,
    eventsReadError,
  });
}

function persistOutcome(
  row: ProvenanceScanRow,
  db: DatabaseSync,
  outcome: unknown,
  cancellationRefs: unknown[] = [],
): "reconciled" | "pending" | "failed" {
  try {
    // The store deduplicates refs by their stable factual key, so repeated
    // reconciliations never duplicate journal references.
    markReviewRuntimeLeaseCancelOutcome(
      { reviewRunId: row.reviewId, outcome, runtimeEventRefs: cancellationRefs },
      db,
    );
    return classifyOutcome(JSON.stringify(outcome)).kind === "terminal" ? "reconciled" : "pending";
  } catch {
    // Persistence failure must never pretend success: the row outcome stays
    // uncertain in the ledger and remains eligible at a later boot.
    return "failed";
  }
}

/**
 * Scan durable provenance rows whose lease release/cancellation is still
 * uncertain and reconcile them against the RuntimeManager. Paginated and
 * deadline-bounded: never an unlimited scan, never a hung boot; residual rows
 * stay eligible and are reported in the result.
 */
export async function reconcileReviewRuntimeLeases(input?: {
  db?: DatabaseSync;
  deps?: Partial<ReviewRuntimeRecoveryDeps>;
  maxRows?: number;
  deadlineMs?: number;
  pageSize?: number;
}): Promise<ReviewRuntimeRecoveryResult> {
  const db = input?.db ?? getDatabase();
  const deps = { ...productionDeps(), ...testDepsOverride, ...input?.deps };
  const maxRows = input?.maxRows ?? RECOVERY_MAX_ROWS;
  const deadlineMs = input?.deadlineMs ?? RECOVERY_SCAN_DEADLINE_MS;
  const pageSize = input?.pageSize ?? RECOVERY_PAGE_SIZE;
  const deadline = Date.now() + deadlineMs;

  const result: ReviewRuntimeRecoveryResult = {
    scanned: 0,
    reconciled: 0,
    retryPending: 0,
    skippedTerminal: 0,
    skippedOwnerAlive: 0,
    uncertainOwner: 0,
    failed: 0,
    residual: 0,
    anomalies: [],
  };

  // Visit each eligible review at most once in a pass. A rotating cursor
  // also prevents a full page of live or permanently failed owners from
  // starving later orphans. Completed history never consumes the row budget.
  const cursorKey = "reviewRuntimeRecoveryCursor";
  const previous = db.prepare("select value from app_settings where key = ?").get(cursorKey) as
    | { value?: string }
    | undefined;
  const start = previous?.value ?? "";
  // IPC may admit new reviews while an old RPC is outstanding. Restrict
  // subsequent pages to rows visible before the first await.
  const { through } = db
    .prepare("select coalesce(max(rowid),0) as through from agent_review_runtime_provenance")
    .get() as { through: number };
  const scanPage = db.prepare(
    `select review_id as reviewId, consumer_id as consumerId, operation_id as operationId
     from agent_review_runtime_provenance
     where ${pendingRuntimeLeaseSql} and rowid <= ? and review_id > ? and (? is null or review_id <= ?)
     order by review_id limit ?`,
  );
  const ownerPids = db.prepare(
    `select o.pid as pid from review_context_attempt_owners o
     join review_attempts a on a.id = o.attempt_id
     where a.review_id = ?`,
  );

  const { total, pending } = db
    .prepare(`select
    (select count(*) from agent_review_runtime_provenance) as total,
    (select count(*) from agent_review_runtime_provenance where ${pendingRuntimeLeaseSql}) as pending`)
    .get() as { total: number; pending: number };
  result.skippedTerminal = total - pending;
  let after = start;
  let wrapped = false;
  let lastScanned: string | undefined;
  while (result.scanned < maxRows && Date.now() < deadline) {
    const end = wrapped ? start : null;
    const rows = scanPage.all(
      through,
      after,
      end,
      end,
      Math.min(pageSize, maxRows - result.scanned),
    ) as ProvenanceScanRow[];
    if (rows.length === 0) {
      if (wrapped || !start) break;
      after = "";
      wrapped = true;
      continue;
    }
    for (const row of rows) {
      if (result.scanned >= maxRows || Date.now() >= deadline) break;
      after = lastScanned = row.reviewId;
      result.scanned += 1;
      // Never touch a lease whose attempt owner process is factually alive.
      const owners = ownerPids.all(row.reviewId) as Array<{ pid: number }>;
      if (owners.length > 0 && owners.some((owner) => !ownerIsAbsent(owner.pid))) {
        result.skippedOwnerAlive += 1;
        continue;
      }
      if (owners.length === 0) {
        // Factual doubt: provenance implies an owner row was written first, so
        // its absence is an anomaly — do not guess, do not touch.
        result.uncertainOwner += 1;
        recordAnomaly(result, {
          reviewId: row.reviewId,
          kind: "uncertain_owner",
          detail: "no owner row for a review with runtime provenance; lease left untouched",
        });
        continue;
      }

      let outcome: "reconciled" | "pending" | "failed";
      try {
        outcome = await reconcileRow(row, db, deps, deadline);
      } catch (error) {
        // Unexpected per-row exception: isolated failure, never scan abort.
        outcome = "failed";
        recordAnomaly(result, {
          reviewId: row.reviewId,
          kind: "scan_row_error",
          detail: boundedDetail(error),
        });
      }
      if (outcome === "reconciled") {
        result.reconciled += 1;
      } else if (outcome === "pending") {
        result.retryPending++;
        recordAnomaly(result, {
          reviewId: row.reviewId,
          kind: "release_pending",
          detail: "Lease release is still uncertain and will be retried.",
        });
      } else {
        result.failed += 1;
        if (!result.anomalies.some((a) => a.reviewId === row.reviewId)) {
          recordAnomaly(result, {
            reviewId: row.reviewId,
            kind: "persist_failed",
            detail: "lease outcome could not be persisted; row stays eligible next boot",
          });
        }
      }
    }
  }
  const unscanned = Math.max(0, pending - result.scanned);
  result.residual = unscanned + result.retryPending;
  if (lastScanned && (unscanned || start)) {
    db.prepare(`insert into app_settings(key,value,updated_at) values(?,?,?)
      on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`).run(
      cursorKey,
      unscanned ? lastScanned : "",
      new Date().toISOString(),
    );
  }
  if (unscanned > 0) {
    if (Date.now() >= deadline) {
      recordAnomaly(result, {
        reviewId: "*scan*",
        kind: "scan_deadline_exceeded",
        detail: `scan deadline ${deadlineMs}ms reached with ${unscanned} unscanned row(s)`,
      });
    } else {
      recordAnomaly(result, {
        reviewId: "*scan*",
        kind: "scan_row_limit",
        detail: `scan row limit ${maxRows} reached with ${unscanned} unscanned row(s)`,
      });
    }
  }
  return result;
}

function recordAnomaly(
  result: ReviewRuntimeRecoveryResult,
  anomaly: ReviewRuntimeRecoveryAnomaly,
): void {
  if (result.anomalies.length < RECOVERY_ANOMALY_LIMIT) {
    result.anomalies.push({
      ...anomaly,
      detail:
        anomaly.detail.length > RELEASE_ERROR_DETAIL_MAX
          ? `${anomaly.detail.slice(0, RELEASE_ERROR_DETAIL_MAX)}…`
          : anomaly.detail,
    });
  }
}
