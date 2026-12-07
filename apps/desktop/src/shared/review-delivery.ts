export const reviewAssessmentValues = {
  reviewVerdict: [
    "pending",
    "no_defects_confirmed",
    "defects_confirmed",
    "hypotheses_only",
    "inconclusive",
  ],
  coverageStatus: ["planned", "partial", "complete", "blocked"],
  testVerdict: ["not_run", "running", "passed", "failed", "infrastructure_failed", "incomplete"],
  evidenceStatus: ["pending", "partial", "incomplete", "complete"],
} as const;

export type ReviewAssessment = {
  [Key in keyof typeof reviewAssessmentValues]: (typeof reviewAssessmentValues)[Key][number];
};

export type ReviewDeliveryResult = ReviewAssessment & {
  schemaVersion: 1;
  resultId: string;
  runId: string;
  attemptId: string | null;
  originSessionId: string;
  originAgentRunId: string;
  originMessageId: string;
  sourceSnapshotId: string | null;
  executionStatus: "completed" | "failed" | "cancelled";
  summary: string;
  /** Import metadata. Availability is determined when the host opens and verifies the bytes. */
  artifactRefs: Array<{
    artifactId: string;
    attemptId: string;
    kind: string;
    completeness: "complete" | "partial";
  }>;
  persistedAt: string;
};

export const reviewDetailSections = ["findings", "tests", "attempts"] as const;
export type ReviewDetailSection = (typeof reviewDetailSections)[number];

export type ReviewDetailCursor = {
  resultId: string;
  section: ReviewDetailSection;
  after: number;
  through: number;
};

export type ReviewDetailRequest = Pick<
  ReviewDeliveryResult,
  "runId" | "resultId" | "originSessionId" | "originAgentRunId"
> & { section: ReviewDetailSection; cursor?: ReviewDetailCursor };

export type ReviewDetail =
  | {
      kind: "finding";
      id: string;
      title: string;
      status: string;
      severity: string;
      locations: readonly { path: string; startLine: number; endLine: number }[];
      expected: string;
      observed: string;
      impact: string;
    }
  | {
      kind: "test";
      id: string;
      title: string;
      status: string;
      attemptId: string;
      testedSnapshotId: string;
      phase: "before" | "after";
      assertion: string | null;
    }
  | {
      kind: "attempt";
      id: string;
      status: string;
      sequence: number;
      retryOfAttemptId: string | null;
    };

export type ReviewDetailPage = { items: ReviewDetail[]; nextCursor: ReviewDetailCursor | null };
