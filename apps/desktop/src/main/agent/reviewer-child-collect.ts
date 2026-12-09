import { isDeepStrictEqual } from "node:util";

import { ReviewAssessmentStore } from "./review-assessment-store";
import type { ReviewExecutionScope } from "./review-execution-store";
import { ReviewFindingStore } from "./review-finding-store";
import {
  parseReviewerChildOutput,
  reviewerObjectivesEquivalent,
  validateReviewerFindingLocations,
} from "./reviewer-child-output";
import { ReviewerChildOutputStore } from "./reviewer-child-output-store";

export type CollectedReviewerChildOutput = {
  normalizedOutput: string;
  summary: string;
  findingIds: string[];
};

function summaryWithLimitations(summary: string, limitations: readonly string[]): string {
  if (limitations.length === 0) return summary;
  return `${summary}\n\nLimitations:\n${limitations.map((limitation) => `- ${limitation}`).join("\n")}`;
}

export async function validateReviewerChildOutputSemantics(
  scope: ReviewExecutionScope,
  input: { text: string; objective: string; baseline: unknown; sourceContentDirectory: string },
): Promise<ReturnType<typeof parseReviewerChildOutput>> {
  const parsed = parseReviewerChildOutput(input.text);
  if (parsed.scope.sourceSnapshotId !== scope.sourceSnapshotId) {
    throw new Error("Reviewer child output does not match the reviewed source snapshot");
  }
  if (!reviewerObjectivesEquivalent(input.objective, parsed.scope.objective)) {
    throw new Error("Reviewer child output does not preserve the admitted review objective");
  }
  if (!isDeepStrictEqual(parsed.scope.baseline, input.baseline)) {
    throw new Error("Reviewer child output does not preserve the reviewed source baseline");
  }
  await validateReviewerFindingLocations(input.sourceContentDirectory, parsed.findings);
  return parsed;
}

/** Converts strict reviewer output into host-owned ledger facts; malformed output throws. */
export async function collectReviewerChildOutput(
  scope: ReviewExecutionScope,
  input: {
    text: string;
    objective: string;
    baseline: unknown;
    sourceContentDirectory: string;
    contractRetryCount?: 0 | 1;
  },
): Promise<CollectedReviewerChildOutput> {
  const parsed = await validateReviewerChildOutputSemantics(scope, input);

  const findings = new ReviewFindingStore();
  const findingIds: string[] = [];
  parsed.findings.forEach((finding, index) => {
    const findingId = `reviewer-finding-${scope.runId}-${index + 1}`;
    findings.recordFinding(scope, {
      findingId,
      title: finding.title,
      locations: [{ path: finding.file, startLine: finding.lineStart, endLine: finding.lineEnd }],
      expectedBehavior: finding.expectedBehavior,
      observedBehavior: finding.observedBehavior,
      condition: finding.condition,
      impact: finding.impact,
      severity: finding.severity,
      confidence: "hypothesis",
      reproductionTestIds: [],
      evidenceArtifactIds: [],
    });
    findingIds.push(findingId);
  });

  new ReviewerChildOutputStore().recordOutput(scope, parsed, {
    contractRetryCount: input.contractRetryCount ?? 0,
  });

  new ReviewAssessmentStore().recordAssessment(scope, {
    id: "reviewer-child-assessment-1",
    afterSequence: 0,
    assessment: {
      reviewVerdict: findingIds.length > 0 ? "hypotheses_only" : "inconclusive",
      coverageStatus: "partial",
      testVerdict: "not_run",
      evidenceStatus: "incomplete",
    },
  });

  const normalizedOutput = `${JSON.stringify(
    {
      ...parsed,
      findings: parsed.findings.map((finding, index) => ({
        findingId: findingIds[index],
        ...finding,
      })),
    },
    null,
    2,
  )}\n`;
  return {
    normalizedOutput,
    summary: summaryWithLimitations(parsed.summary, parsed.limitations),
    findingIds,
  };
}
