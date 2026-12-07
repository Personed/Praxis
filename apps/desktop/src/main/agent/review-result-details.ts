import type { DatabaseSync } from "node:sqlite";
import type {
  ReviewDetail,
  ReviewDetailPage,
  ReviewDetailRequest,
} from "../../shared/review-delivery";
import { getDatabase } from "../db/database";
import { ReviewDeliveryStore } from "./review-delivery-store";
import { ReviewExecutionStore } from "./review-execution-store";
import { ReviewFindingStore } from "./review-finding-store";
import { ReviewLedgerStore } from "./review-ledger-store";

const detailPageSize = 20;

/** Read the journals behind a result sealed for this exact origin. */
export function readReviewResultDetails(
  request: ReviewDetailRequest,
  db: DatabaseSync = getDatabase(),
): ReviewDetailPage {
  const { runId, originSessionId, originAgentRunId, resultId, section, cursor } = request;
  const origin = { runId, originSessionId, originAgentRunId };
  const result = new ReviewDeliveryStore(db).getResult(origin);
  if (!result || result.resultId !== resultId) {
    throw new Error("Review result is unavailable in the requested origin");
  }
  if (cursor && (cursor.resultId !== resultId || cursor.section !== section)) {
    throw new Error("Review detail cursor does not belong to this result and section");
  }
  const { childSessionId, sourceSnapshotId } = new ReviewLedgerStore(db).getRun(origin);
  if (!childSessionId || !sourceSnapshotId) return { items: [], nextCursor: null };
  const scope = { ...origin, sourceSnapshotId, sessionScope: childSessionId };

  const options = cursor
    ? { limit: detailPageSize, cursor: { ...scope, after: cursor.after, through: cursor.through } }
    : { limit: detailPageSize };
  const resultPage = (
    items: ReviewDetail[],
    next: { after: number; through: number } | null,
  ): ReviewDetailPage => ({
    items,
    nextCursor: next ? { resultId, section, after: next.after, through: next.through } : null,
  });

  if (section === "findings") {
    const page = new ReviewFindingStore(db).listFindings(scope, options);
    return resultPage(
      page.findings.map((finding) => ({
        kind: "finding",
        id: finding.findingId,
        title: finding.title,
        status: finding.confidence,
        severity: finding.severity,
        locations: finding.locations,
        expected: finding.expectedBehavior,
        observed: finding.observedBehavior,
        impact: finding.impact,
      })),
      page.nextCursor,
    );
  }
  const execution = new ReviewExecutionStore(db);
  if (section === "tests") {
    const page = execution.listTests(scope, {
      limit: detailPageSize,
      ...(options.cursor ? { cursor: { ...options.cursor, table: "review_tests" } } : {}),
    });
    return resultPage(
      page.tests.map((test) => ({
        kind: "test",
        id: test.testId,
        title: test.origin,
        status: test.status,
        attemptId: test.attemptId,
        testedSnapshotId: test.testedSnapshotId,
        phase: test.phase,
        assertion: test.assertionSummary,
      })),
      page.nextCursor,
    );
  }
  const page = execution.listAttempts(scope, {
    limit: detailPageSize,
    ...(options.cursor ? { cursor: { ...options.cursor, table: "review_attempts" } } : {}),
  });
  return resultPage(
    page.attempts.map((attempt) => ({
      kind: "attempt",
      id: attempt.attemptId,
      sequence: attempt.sequence,
      status: attempt.state,
      retryOfAttemptId: attempt.retryOfAttemptId,
    })),
    page.nextCursor,
  );
}
