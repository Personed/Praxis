import type { DatabaseSync } from "node:sqlite";

import { getDatabase } from "../db/database";

/** Durable provenance row for one product review's runtime consumption. */
export type ReviewRuntimeProvenanceRow = {
  reviewId: string;
  consumerId: string;
  operationId: string | null;
  artifactVersion: string | null;
  artifactDigest: string | null;
  manifestSelected: string | null;
  runtimeEventRefs: unknown[];
  diagnosticRefs: unknown[];
  leaseCancelOutcome: unknown;
  runtimeReadyObservedBeforeReviewStart: boolean;
  localExecutionFallbackObserved: boolean;
  localAnalysisLabel: string | null;
  preparationFailureKind: string | null;
  createdAt: string;
  updatedAt: string;
};

function parseJsonArray(value: string): unknown[] {
  const parsed = JSON.parse(value);
  return Array.isArray(parsed) ? parsed : [];
}

function readRow(row: Record<string, unknown>): ReviewRuntimeProvenanceRow {
  return {
    reviewId: row.review_id as string,
    consumerId: row.consumer_id as string,
    operationId: (row.operation_id as string | null) ?? null,
    artifactVersion: (row.artifact_version as string | null) ?? null,
    artifactDigest: (row.artifact_digest as string | null) ?? null,
    manifestSelected: (row.manifest_selected as string | null) ?? null,
    runtimeEventRefs: parseJsonArray(row.runtime_event_refs_json as string),
    diagnosticRefs: parseJsonArray(row.diagnostic_refs_json as string),
    leaseCancelOutcome: JSON.parse((row.lease_cancel_outcome_json as string) ?? "null"),
    runtimeReadyObservedBeforeReviewStart: row.runtime_ready_observed_before_review_start === 1,
    localExecutionFallbackObserved: row.local_execution_fallback_observed === 1,
    localAnalysisLabel: (row.local_analysis_label as string | null) ?? null,
    preparationFailureKind: (row.preparation_failure_kind as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/** Canonical reader for the provenance row of one review run (future probe surface). */
export function readReviewRuntimeProvenance(
  reviewRunId: string,
  db?: DatabaseSync,
): ReviewRuntimeProvenanceRow | undefined {
  const database = db ?? getDatabase();
  const row = database
    .prepare("select * from agent_review_runtime_provenance where review_id = ?")
    .get(reviewRunId) as Record<string, unknown> | undefined;
  return row ? readRow(row) : undefined;
}

/**
 * Persist the pending provenance row BEFORE any RuntimeManager mutation. The
 * row existing before `ensure_ready` is what makes the consumption auditable
 * even when preparation itself fails.
 */
export function insertPendingReviewRuntimeProvenance(
  input: { reviewRunId: string; consumerId: string },
  db?: DatabaseSync,
): void {
  const database = db ?? getDatabase();
  const now = new Date().toISOString();
  database
    .prepare(
      `insert into agent_review_runtime_provenance (
        review_id, consumer_id, operation_id, artifact_version, artifact_digest,
        manifest_selected, runtime_event_refs_json, diagnostic_refs_json,
        lease_cancel_outcome_json, runtime_ready_observed_before_review_start,
        local_execution_fallback_observed, local_analysis_label,
        preparation_failure_kind, created_at, updated_at
      ) values (?, ?, null, null, null, null, '[]', '[]', 'null', 0, 0, null, null, ?, ?)`,
    )
    .run(input.reviewRunId, input.consumerId, now, now);
}

/** Persist the observed ready operation with its factual artifact/event/diagnostic refs. */
export function markReviewRuntimeReady(
  input: {
    reviewRunId: string;
    operationId: string;
    artifactVersion: string | null;
    artifactDigest: string | null;
    manifestSelected: string | null;
    runtimeEventRefs: unknown[];
    diagnosticRefs: unknown[];
  },
  db?: DatabaseSync,
): void {
  const database = db ?? getDatabase();
  database
    .prepare(
      `update agent_review_runtime_provenance set
        operation_id = ?, artifact_version = ?, artifact_digest = ?, manifest_selected = ?,
        runtime_event_refs_json = ?, diagnostic_refs_json = ?,
        runtime_ready_observed_before_review_start = 1, updated_at = ?
      where review_id = ?`,
    )
    .run(
      input.operationId,
      input.artifactVersion,
      input.artifactDigest,
      input.manifestSelected,
      JSON.stringify(input.runtimeEventRefs),
      JSON.stringify(input.diagnosticRefs),
      new Date().toISOString(),
      input.reviewRunId,
    );
}

/** Persist the lease cancellation outcome and merge cancellation event refs. */
export function markReviewRuntimeLeaseCancelOutcome(
  input: { reviewRunId: string; outcome: unknown; runtimeEventRefs: unknown[] },
  db?: DatabaseSync,
): void {
  const database = db ?? getDatabase();
  const current = readReviewRuntimeProvenance(input.reviewRunId, database);
  const merged = [...(current?.runtimeEventRefs ?? []), ...input.runtimeEventRefs];
  database
    .prepare(
      `update agent_review_runtime_provenance set
        lease_cancel_outcome_json = ?, runtime_event_refs_json = ?, updated_at = ?
      where review_id = ?`,
    )
    .run(
      JSON.stringify(input.outcome ?? null),
      JSON.stringify(merged),
      new Date().toISOString(),
      input.reviewRunId,
    );
}

/** Persist the fail-closed preparation failure kind; the reviewer never executes. */
export function markReviewRuntimePreparationFailed(
  input: { reviewRunId: string; kind: string; diagnosticRefs?: unknown[] },
  db?: DatabaseSync,
): void {
  const database = db ?? getDatabase();
  database
    .prepare(
      `update agent_review_runtime_provenance set
        preparation_failure_kind = ?, diagnostic_refs_json = ?, updated_at = ?
      where review_id = ?`,
    )
    .run(
      input.kind,
      JSON.stringify(input.diagnosticRefs ?? []),
      new Date().toISOString(),
      input.reviewRunId,
    );
}
