import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  MAX_AGENT_EVENT_PAGE_SIZE,
  MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES,
} from "../../shared/agent-events";
import type { AgentEvent } from "../../shared/contracts";
import type {
  ReviewDeliveryResult,
  ReviewInspection,
  ReviewInspectionRequest,
} from "../../shared/review-delivery";
import { getDatabase } from "../db/database";
import { recordAgentEvent } from "./agent-event-store";
import { ReviewExecutionStore } from "./review-execution-store";
import {
  type ReviewLedgerScope,
  ReviewLedgerStore,
  type ReviewRun,
  requireReviewLedgerIdentity,
  withReviewLedgerWrite,
} from "./review-ledger-store";

import { readReviewRuntimeProvenance } from "./review-runtime-provenance-store";

type OutboxRow = {
  requestHash: string;
  resultJson: string;
  eventCursor: number | null;
};

type PendingOutboxRow = ReviewLedgerScope & { rowId: number };
const OUTBOX_PAGE_SIZE = 128;

type ReviewResultEvent = Extract<AgentEvent, { type: "review.result" }>;

type ResultInput = {
  resultId: string;
  summary: string;
  artifactIds?: readonly string[];
};

function resultEvent(result: ReviewDeliveryResult): ReviewResultEvent {
  return {
    type: "review.result",
    sessionId: result.originSessionId,
    runId: result.originAgentRunId,
    result,
  };
}

/** Host-owned result and publication intent. Reading a result has no delivery side effects. */
export class ReviewDeliveryStore {
  private readonly ledger: ReviewLedgerStore;
  private readonly execution: ReviewExecutionStore;

  constructor(private readonly db: DatabaseSync = getDatabase()) {
    this.ledger = new ReviewLedgerStore(db);
    this.execution = new ReviewExecutionStore(db);
  }

  /** The terminal transition and outbox intent survive or roll back together. */
  finalizeRun(
    scope: ReviewLedgerScope,
    transition: Parameters<ReviewLedgerStore["transition"]>[1],
    input: ResultInput,
  ): ReviewDeliveryResult {
    return withReviewLedgerWrite(this.db, () => {
      this.ledger.transition(scope, transition);
      if (input.artifactIds !== undefined) return this.sealResult(scope, input);
      const prior = this.getResult(scope);
      const artifactIds = prior
        ? prior.artifactRefs.map(({ artifactId }) => artifactId)
        : (
            this.db
              .prepare("select id from review_artifacts where review_id = ?")
              .all(scope.runId) as Array<{ id: string }>
          ).map(({ id }) => id);
      return this.sealResult(scope, { ...input, artifactIds });
    });
  }

  sealResult(scope: ReviewLedgerScope, input: ResultInput): ReviewDeliveryResult {
    requireReviewLedgerIdentity(input.resultId);
    const artifactIds = [...new Set(input.artifactIds ?? [])].sort();
    const requestHash = createHash("sha256")
      .update(JSON.stringify([input.resultId, input.summary, artifactIds]))
      .digest("hex");

    return withReviewLedgerWrite(this.db, () => {
      const run = this.ledger.getRun(scope);
      const existing = this.findOutbox(run.runId);
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new Error("Review result was already sealed with a different payload");
        }
        return JSON.parse(existing.resultJson) as ReviewDeliveryResult;
      }

      const result = this.buildResult(run, input, artifactIds);
      if (
        Buffer.byteLength(JSON.stringify(resultEvent(result))) > MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES
      ) {
        throw new RangeError("Review result exceeds the agent event payload limit");
      }
      this.db
        .prepare(`insert into review_result_outbox (review_id, result_id, request_hash, result_json)
          values (?, ?, ?, ?)`)
        .run(run.runId, result.resultId, requestHash, JSON.stringify(result));
      return result;
    });
  }

  getResult(scope: ReviewLedgerScope): ReviewDeliveryResult | null {
    const row = this.findOutbox(this.ledger.getRun(scope).runId);
    return row ? (JSON.parse(row.resultJson) as ReviewDeliveryResult) : null;
  }

  /** Read live cleanup state separately so retries cannot rewrite or republish the sealed result. */
  inspectResult(request: ReviewInspectionRequest): ReviewInspection {
    const run = this.ledger.getRun(request);
    const row = this.findOutbox(run.runId);
    if (row?.eventCursor == null) throw new Error("Review result has not been delivered");
    const result = JSON.parse(row.resultJson) as ReviewDeliveryResult;
    if (
      result.resultId !== request.resultId ||
      result.runId !== run.runId ||
      result.sourceSnapshotId !== run.sourceSnapshotId ||
      result.originSessionId !== request.originSessionId ||
      result.originAgentRunId !== request.originAgentRunId
    )
      throw new Error("Review result scope mismatch");
    const runtime = readReviewRuntimeProvenance(run.runId, this.db);
    const lease = runtime?.leaseCancelOutcome;
    const outcome = lease && typeof lease === "object" && "outcome" in lease ? lease.outcome : null;
    const last = this.db
      .prepare(`select json_extract(event_json, '$.reasonCode') as reason
      from review_lifecycle_events where review_id = ? and sequence = ?`)
      .get(run.runId, run.lifecycleSequence);
    const details: ReviewInspection = {
      runtime: runtime
        ? {
            prepared: runtime.runtimeReadyObservedBeforeReviewStart,
            localFallback: runtime.localExecutionFallbackObserved,
            release:
              outcome === "confirmed_cancelled"
                ? "confirmed"
                : outcome === "outcome_unknown"
                  ? "unknown"
                  : "pending",
          }
        : null,
      reason:
        typeof last?.reason === "string" && /^[a-zA-Z0-9_.-]{1,120}$/.test(last.reason)
          ? last.reason
          : null,
      commands: [],
      tests: [],
      artifacts: [],
      truncated: false,
    };
    if (!run.sourceSnapshotId || !run.childSessionId) return details;
    const scope = {
      ...request,
      sourceSnapshotId: run.sourceSnapshotId,
      sessionScope: run.childSessionId,
    };
    const limit = 32;
    const commands = this.execution.listCommands(scope, { limit });
    const tests = this.execution.listTests(scope, { limit });
    details.commands = commands.commands.map(
      ({ sequence, tool, resultState, exitCode, attemptId }) => ({
        sequence,
        tool: tool.slice(0, 128),
        state: resultState,
        exitCode,
        attemptId: attemptId.slice(0, 128),
      }),
    );
    details.tests = tests.tests.map(
      ({ sequence, framework, origin, status, phase, testedSnapshotId, testId }) => ({
        sequence,
        framework: framework.slice(0, 128),
        origin: origin.slice(0, 128),
        status,
        phase,
        snapshot: testedSnapshotId.slice(0, 160),
        testId: testId.slice(0, 160),
      }),
    );
    details.artifacts = result.artifactRefs.slice(0, limit).map(({ artifactId, attemptId }) => {
      const ref = this.execution.getArtifactReference(scope, artifactId);
      if (ref.attemptId !== attemptId) throw new Error("Review evidence scope mismatch");
      return { id: artifactId, sha256: ref.sha256, bytes: ref.sizeBytes };
    });
    details.truncated = !!(
      commands.nextCursor ||
      tests.nextCursor ||
      result.artifactRefs.length > limit
    );
    return details;
  }

  getResultForChild(parentSessionId: string, childSessionId: string): ReviewDeliveryResult | null {
    const row = this.db
      .prepare(`select o.result_json as resultJson
      from review_result_outbox o join review_runs r on r.id = o.review_id
      join agent_sessions child on child.id = r.child_session_id
      where r.origin_session_id = ? and child.id = ? and child.parent_session_id = r.origin_session_id
        and child.workspace_id = r.workspace_id`)
      .get(parentSessionId, childSessionId) as { resultJson: string } | undefined;
    return row ? (JSON.parse(row.resultJson) as ReviewDeliveryResult) : null;
  }

  listPending(limit = OUTBOX_PAGE_SIZE): ReviewLedgerScope[] {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Invalid outbox page size");
    return this.pendingPage(
      0,
      Number.MAX_SAFE_INTEGER,
      Math.min(limit, MAX_AGENT_EVENT_PAGE_SIZE),
    ).map(({ rowId: _rowId, ...scope }) => scope);
  }

  /** Capture the boot boundary before IPC starts admitting new reviews. */
  pendingThrough(): number {
    const { through } = this.db
      .prepare(
        "select coalesce(max(rowid), 0) as through from review_result_outbox where event_cursor is null",
      )
      .get() as { through: number };
    return through;
  }

  /** Notify an already mounted renderer only after the event and cursor commit. */
  recoverPending(
    onFailure: (scope: ReviewLedgerScope, error: unknown) => void,
    options?: {
      through: number;
      onDelivery: (event: ReviewResultEvent & { eventCursor: number }) => void;
    },
  ): void {
    const through = options?.through ?? this.pendingThrough();
    let after = 0;
    while (after < through) {
      const page = this.pendingPage(after, through, OUTBOX_PAGE_SIZE);
      if (page.length === 0) break;
      for (const { rowId, ...scope } of page) {
        after = rowId;
        try {
          const publication = this.publish(scope);
          if (publication.shouldNotify) options?.onDelivery(publication.event);
        } catch (error) {
          onFailure(scope, error);
        }
      }
    }
  }

  /** The event and its cursor are committed together before IPC can be attempted. */
  publish(scope: ReviewLedgerScope): {
    event: ReviewResultEvent & { eventCursor: number };
    shouldNotify: boolean;
  } {
    return withReviewLedgerWrite(this.db, () => {
      const run = this.ledger.getRun(scope);
      const row = this.findOutbox(run.runId);
      if (!row) throw new Error("Review result has not been sealed");
      const result = JSON.parse(row.resultJson) as ReviewDeliveryResult;
      const event = resultEvent(result);
      if (row.eventCursor !== null) {
        return { event: { ...event, eventCursor: row.eventCursor }, shouldNotify: false };
      }

      const eventCursor = recordAgentEvent(event, {
        database: this.db,
        idempotencyKey: `review-result:${JSON.stringify([run.runId, result.resultId])}`,
      });
      const marked = this.db
        .prepare("update review_result_outbox set event_cursor = ? where review_id = ?")
        .run(eventCursor, run.runId);
      if (marked.changes !== 1) throw new Error("Could not commit the review delivery cursor");
      const activeOrigin = this.db
        .prepare("select 1 from agent_sessions where id = ? and archived_at is null")
        .get(run.originSessionId);
      return { event: { ...event, eventCursor }, shouldNotify: activeOrigin !== undefined };
    });
  }

  private findOutbox(runId: string): OutboxRow | undefined {
    return this.db
      .prepare(`select request_hash as requestHash, result_json as resultJson,
          event_cursor as eventCursor from review_result_outbox where review_id = ?`)
      .get(runId) as OutboxRow | undefined;
  }

  private pendingPage(after: number, through: number, limit: number): PendingOutboxRow[] {
    return this.db
      .prepare(`select o.rowid as rowId, r.id as runId, r.origin_session_id as originSessionId,
          r.origin_agent_run_id as originAgentRunId
        from review_result_outbox o join review_runs r on r.id = o.review_id
        where o.event_cursor is null and o.rowid > ? and o.rowid <= ? order by o.rowid limit ?`)
      .all(after, through, limit) as PendingOutboxRow[];
  }

  private buildResult(
    run: ReviewRun,
    input: ResultInput,
    artifactIds: string[],
  ): ReviewDeliveryResult {
    const { executionStatus, sourceSnapshotId, childSessionId } = run;
    if (
      executionStatus !== "completed" &&
      executionStatus !== "failed" &&
      executionStatus !== "cancelled"
    ) {
      throw new Error("Review must be terminal before sealing its result");
    }
    const attempt = this.db
      .prepare(`select a.id, s.state from review_attempts a
        left join review_attempt_settlements s on s.attempt_id = a.id
        where a.review_id = ? order by a.sequence desc limit 1`)
      .get(run.runId) as { id: string; state: string | null } | undefined;
    if (attempt?.state === null || (executionStatus === "completed" && !attempt)) {
      throw new Error("Review result requires a settled execution attempt");
    }
    if (artifactIds.length && (sourceSnapshotId === null || childSessionId === null)) {
      throw new Error("Review artifacts require a captured snapshot and child session");
    }
    const artifactRefs = this.artifactReferences(run, artifactIds);
    const artifactImportFailures =
      sourceSnapshotId !== null && childSessionId !== null
        ? this.execution.listArtifactImportFailures({
            ...run,
            sourceSnapshotId,
            sessionScope: childSessionId,
          })
        : [];

    return {
      schemaVersion: 1,
      resultId: input.resultId,
      runId: run.runId,
      attemptId: attempt?.id ?? null,
      originSessionId: run.originSessionId,
      originAgentRunId: run.originAgentRunId,
      originMessageId: run.originMessageId,
      sourceSnapshotId,
      executionStatus,
      reviewVerdict: run.reviewVerdict,
      coverageStatus: run.coverageStatus,
      testVerdict: run.testVerdict,
      evidenceStatus: run.evidenceStatus,
      summary: input.summary,
      artifactRefs,
      ...(artifactImportFailures.length ? { artifactImportFailures } : {}),
      persistedAt: new Date().toISOString(),
    };
  }

  private artifactReferences(
    run: ReviewRun,
    ids: readonly string[],
  ): ReviewDeliveryResult["artifactRefs"] {
    if (run.sourceSnapshotId === null || run.childSessionId === null) return [];
    const scope = {
      ...run,
      sourceSnapshotId: run.sourceSnapshotId,
      sessionScope: run.childSessionId,
    };
    return ids.map((artifactId) => {
      const { attemptId, kind, completeness } = this.execution.getArtifactReference(
        scope,
        artifactId,
      );
      return { artifactId, attemptId, kind, completeness };
    });
  }
}
