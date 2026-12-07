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

export function startReviewContextExecution(
  scope: ReviewExecutionScope,
  input: { contextSnapshotId: string; originMessageId: string },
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
  });
  return { scope, attemptId };
}

export function settleReviewContextExecution(
  { scope, attemptId }: ReviewContextExecution,
  input: { status: ReviewDeliveryResult["executionStatus"]; summary: string },
): ReviewDeliveryResult {
  const db = getDatabase();
  const ledger = new ReviewLedgerStore(db);
  const execution = new ReviewExecutionStore(db);
  const delivery = new ReviewDeliveryStore(db);
  const result = { resultId: `review:${scope.runId}`, summary: input.summary, artifactIds: [] };
  return withReviewLedgerWrite(db, () => {
    const prior = delivery.getResult(scope);
    if (prior) {
      if (prior.executionStatus !== input.status) {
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
    }
    return delivery.finalizeRun(scope, transition(terminal), result);
  });
}
