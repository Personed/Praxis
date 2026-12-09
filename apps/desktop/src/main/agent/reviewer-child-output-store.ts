import type { DatabaseSync } from "node:sqlite";

import { getDatabase } from "../db/database";
import type { ReviewExecutionScope } from "./review-execution-store";
import { ReviewExecutionStore } from "./review-execution-store";
import { withReviewLedgerWrite } from "./review-ledger-store";
import type { ParsedReviewerChildOutput } from "./reviewer-child-output";

export type ReviewerChildOutputRecord = {
  runId: string;
  output: ParsedReviewerChildOutput;
  unsupportedHypothesisCount: number;
  contractRetryCount: number;
  createdAt: string;
};

type Row = {
  reviewId: string;
  outputJson: string;
  unsupportedHypothesisCount: number;
  contractRetryCount: number;
  createdAt: string;
};

function fromRow(row: Row): ReviewerChildOutputRecord {
  return {
    runId: row.reviewId,
    output: JSON.parse(row.outputJson) as ParsedReviewerChildOutput,
    unsupportedHypothesisCount: row.unsupportedHypothesisCount,
    contractRetryCount: row.contractRetryCount,
    createdAt: row.createdAt,
  };
}

/** Persists the final schema-valid reviewer-child output as audit evidence for later evaluation. */
export class ReviewerChildOutputStore {
  private readonly execution: ReviewExecutionStore;

  constructor(private readonly db: DatabaseSync = getDatabase()) {
    this.execution = new ReviewExecutionStore(db);
  }

  recordOutput(
    scope: ReviewExecutionScope,
    output: ParsedReviewerChildOutput,
    options: { contractRetryCount?: 0 | 1 } = {},
  ): void {
    const outputJson = JSON.stringify(output);
    const contractRetryCount = options.contractRetryCount ?? 0;
    withReviewLedgerWrite(this.db, () => {
      this.execution.getRun(scope);
      const prior = this.findRow(scope.runId);
      if (prior) {
        if (
          prior.outputJson !== outputJson ||
          prior.unsupportedHypothesisCount !== output.unsupportedHypotheses.length ||
          prior.contractRetryCount !== contractRetryCount
        ) {
          throw new Error("Conflicting reviewer child output for review run");
        }
        return;
      }
      this.db
        .prepare(
          `insert into reviewer_child_outputs (
            review_id, output_json, unsupported_hypothesis_count, contract_retry_count, created_at
          ) values (?, ?, ?, ?, ?)`,
        )
        .run(
          scope.runId,
          outputJson,
          output.unsupportedHypotheses.length,
          contractRetryCount,
          new Date().toISOString(),
        );
    });
  }

  getOutput(scope: ReviewExecutionScope): ReviewerChildOutputRecord | null {
    this.execution.getRun(scope);
    const row = this.findRow(scope.runId);
    return row ? fromRow(row) : null;
  }

  private findRow(runId: string): Row | undefined {
    return this.db
      .prepare(
        `select review_id as reviewId, output_json as outputJson,
          unsupported_hypothesis_count as unsupportedHypothesisCount,
          contract_retry_count as contractRetryCount, created_at as createdAt
        from reviewer_child_outputs where review_id = ?`,
      )
      .get(runId) as Row | undefined;
  }
}
