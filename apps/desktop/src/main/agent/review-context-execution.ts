import { randomUUID } from "node:crypto";
import type { ReviewDeliveryResult } from "../../shared/review-delivery";
import { getDatabase } from "../db/database";
import { ReviewDeliveryStore } from "./review-delivery-store";
import { type ReviewExecutionScope, ReviewExecutionStore } from "./review-execution-store";
import {
  ReviewLedgerStore,
  type ReviewLifecycleChange,
  withReviewLedgerWrite,
} from "./review-ledger-store";

export type ReviewContextExecution = { scope: ReviewExecutionScope; attemptId: string };

const REVIEW_RECOVERY_PAGE_SIZE = 128;

type OwnedAttemptRow = ReviewExecutionScope & { attemptId: string; pid: number; rowId: number };

export function startReviewContextExecution(
  scope: ReviewExecutionScope,
  input: { contextSnapshotId: string; originMessageId: string | null },
): ReviewContextExecution {
  const db = getDatabase();
  const ledger = new ReviewLedgerStore(db);
  const execution = new ReviewExecutionStore(db);
  const attemptId = randomUUID();
  withReviewLedgerWrite(db, () => {
    const review = ledger.getRun(scope);
    if (
      review.contextSnapshotId !== input.contextSnapshotId ||
      review.sourceSnapshotId !== scope.sourceSnapshotId ||
      review.originMessageId !== input.originMessageId
    ) {
      throw new Error("Reviewer context does not match the admitted review");
    }
    ledger.transition(scope, {
      id: `review-context:${attemptId}:environment_ready`,
      afterSequence: review.lifecycleSequence,
      change: { type: "environment_ready", childSessionId: scope.sessionScope },
    });
    execution.startAttempt(scope, { attemptId });
    db.prepare("insert into review_context_attempt_owners (attempt_id, pid) values (?, ?)").run(
      attemptId,
      process.pid,
    );
  });
  return { scope, attemptId };
}

export function settleReviewContextExecution(
  { scope, attemptId }: ReviewContextExecution,
  input: { status: ReviewDeliveryResult["executionStatus"] | "interrupted"; summary: string },
): ReviewDeliveryResult {
  const db = getDatabase();
  const ledger = new ReviewLedgerStore(db);
  const execution = new ReviewExecutionStore(db);
  const delivery = new ReviewDeliveryStore(db);
  const result = { resultId: `review:${scope.runId}`, summary: input.summary, artifactIds: [] };
  return withReviewLedgerWrite(db, () => {
    const prior = delivery.getResult(scope);
    if (prior) {
      if (prior.executionStatus !== (input.status === "interrupted" ? "failed" : input.status)) {
        throw new Error("Reviewer result was already settled with a different status");
      }
      return delivery.sealResult(scope, result);
    }
    const transition = (change: ReviewLifecycleChange) => ({
      id: `review-context:${attemptId}:${change.type}`,
      afterSequence: ledger.getRun(scope).lifecycleSequence,
      change,
    });
    execution.finishAttempt(scope, attemptId, input.status);
    let terminal: ReviewLifecycleChange;
    switch (input.status) {
      case "completed":
        ledger.transition(scope, transition({ type: "execution_settled" }));
        terminal = { type: "collection_completed" };
        break;
      case "cancelled":
        ledger.transition(scope, transition({ type: "cancel_requested" }));
        terminal = { type: "cancel_confirmed" };
        break;
      case "failed":
        terminal = { type: "execution_infrastructure_failed", reasonCode: "reviewer_child_failed" };
        break;
      case "interrupted":
        terminal = {
          type: "execution_infrastructure_failed",
          reasonCode: "reviewer_host_exited_without_result",
        };
        break;
    }
    return delivery.finalizeRun(scope, transition(terminal), result);
  });
}

function ownerIsAbsent(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Recover Pi attempts whose owning sidecar exited before it could seal a result. */
export function recoverInterruptedReviewContextExecutions(
  onFailure: (scope: ReviewExecutionScope, error: unknown) => void,
): void {
  const db = getDatabase();
  const { through } = db
    .prepare("select coalesce(max(rowid), 0) as through from review_context_attempt_owners")
    .get() as { through: number };
  const page = db.prepare(`select o.rowid as rowId, o.pid, a.id as attemptId,
    r.id as runId, r.origin_session_id as originSessionId, r.origin_agent_run_id as originAgentRunId,
    r.source_snapshot_id as sourceSnapshotId, r.child_session_id as sessionScope
    from review_context_attempt_owners o join review_attempts a on a.id = o.attempt_id
    join review_runs r on r.id = a.review_id
    left join review_attempt_settlements s on s.attempt_id = a.id
    where s.attempt_id is null and o.rowid > ? and o.rowid <= ? order by o.rowid limit ?`);
  let after = 0;
  while (after < through) {
    const attempts = page.all(after, through, REVIEW_RECOVERY_PAGE_SIZE) as OwnedAttemptRow[];
    if (attempts.length === 0) break;
    for (const { attemptId, pid, rowId, ...scope } of attempts) {
      after = rowId;
      if (!ownerIsAbsent(pid)) continue;
      try {
        settleReviewContextExecution(
          { scope, attemptId },
          {
            status: "interrupted",
            summary:
              "The reviewer host exited before saving the result. Review effects may be uncertain.",
          },
        );
      } catch (error) {
        onFailure(scope, error);
      }
    }
  }
}
