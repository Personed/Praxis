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

export const reviewArtifactFailureStates = {
  quota_exceeded: "incomplete_quota",
  transfer_interrupted: "incomplete_interrupted",
  integrity_mismatch: "missing",
} as const;

export type ReviewArtifactFailureReason = keyof typeof reviewArtifactFailureStates;

export type ReviewArtifactImportFailure = {
  artifactId: string;
  attemptId: string;
  reasonCode: ReviewArtifactFailureReason;
  completeness: (typeof reviewArtifactFailureStates)[ReviewArtifactFailureReason];
};

export type ReviewDeliveryResult = ReviewAssessment & {
  schemaVersion: 1;
  resultId: string;
  runId: string;
  attemptId: string | null;
  originSessionId: string;
  originAgentRunId: string | null;
  originMessageId: string | null;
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
  artifactImportFailures?: ReviewArtifactImportFailure[];
  persistedAt: string;
};
