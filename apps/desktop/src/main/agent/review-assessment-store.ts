import type { DatabaseSync } from "node:sqlite";
import { type ReviewAssessment, reviewAssessmentValues } from "../../shared/review-delivery";
import { getDatabase } from "../db/database";
import { type ReviewExecutionScope, ReviewExecutionStore } from "./review-execution-store";
import { ReviewFindingStore } from "./review-finding-store";
import { requireReviewLedgerIdentity, withReviewLedgerWrite } from "./review-ledger-store";
import { ReviewPatchStore } from "./review-patch-store";

type AssessmentRecord = {
  runId: string;
  id: string;
  sequence: number;
  assessment: ReviewAssessment;
  createdAt: string;
};

type AssessmentRow = Omit<AssessmentRecord, "assessment"> & { assessmentJson: string };

const selectAssessments = `select review_id as runId, id, sequence, assessment_json as assessmentJson,
  created_at as createdAt from review_assessments where review_id = ?`;

function fromRow({ assessmentJson, ...row }: AssessmentRow): AssessmentRecord {
  return { ...row, assessment: JSON.parse(assessmentJson) as ReviewAssessment };
}

/** The review collector writes assessment revisions independently of execution lifecycle. */
export class ReviewAssessmentStore {
  private readonly execution: ReviewExecutionStore;
  private readonly findings: ReviewFindingStore;
  private readonly patches: ReviewPatchStore;

  constructor(private readonly db: DatabaseSync = getDatabase()) {
    this.execution = new ReviewExecutionStore(db);
    this.findings = new ReviewFindingStore(db);
    this.patches = new ReviewPatchStore(db);
  }

  recordAssessment(
    scope: ReviewExecutionScope,
    input: { id: string; afterSequence: number; assessment: ReviewAssessment },
  ): AssessmentRecord {
    requireReviewLedgerIdentity(input.id);
    const { reviewVerdict, coverageStatus, testVerdict, evidenceStatus } = input.assessment;
    const assessment = { reviewVerdict, coverageStatus, testVerdict, evidenceStatus };
    for (const field of Object.keys(reviewAssessmentValues) as Array<keyof ReviewAssessment>) {
      const values: readonly string[] = reviewAssessmentValues[field];
      if (!values.includes(assessment[field]))
        throw new Error(`Invalid review assessment ${field}`);
    }
    const assessmentJson = JSON.stringify(assessment);

    return withReviewLedgerWrite(this.db, () => {
      this.execution.getRun(scope);
      const prior = this.db.prepare(`${selectAssessments} and id = ?`).get(scope.runId, input.id) as
        | AssessmentRow
        | undefined;
      if (prior) {
        if (prior.assessmentJson !== assessmentJson || prior.sequence !== input.afterSequence + 1) {
          throw new Error("Conflicting review assessment ID");
        }
        return fromRow(prior);
      }
      const latest = this.latestAssessment(scope.runId)?.sequence ?? 0;
      if (latest !== input.afterSequence) throw new Error("Stale review assessment revision");
      this.validateFacts(scope, assessment);

      const record = {
        runId: scope.runId,
        id: input.id,
        sequence: latest + 1,
        assessment,
        createdAt: new Date().toISOString(),
      };
      this.db
        .prepare(`
        insert into review_assessments (review_id, sequence, id, assessment_json, created_at)
        values (?, ?, ?, ?, ?)
      `)
        .run(record.runId, record.sequence, record.id, assessmentJson, record.createdAt);
      this.db
        .prepare(`
        update review_runs set review_verdict = ?, coverage_status = ?, test_verdict = ?, evidence_status = ?
        where id = ?
      `)
        .run(reviewVerdict, coverageStatus, testVerdict, evidenceStatus, scope.runId);
      return record;
    });
  }

  getLatestAssessment(scope: ReviewExecutionScope): AssessmentRecord | null {
    this.execution.getRun(scope);
    const latest = this.latestAssessment(scope.runId);
    return latest ? fromRow(latest) : null;
  }

  /** A bounded Harness view. The journals remain available through their paginated readers. */
  getProjection(scope: ReviewExecutionScope, limit = 20) {
    this.db.exec("savepoint review_projection_read");
    try {
      const run = this.execution.getRun(scope);
      const tests = this.execution.listTests(scope, { limit });
      const attempts = this.execution.listAttempts(scope, { limit });
      const commands = this.execution.listCommands(scope, { limit });
      const artifacts = this.execution.listArtifactReferences(scope, { limit });
      const findings = this.findings.listFindings(scope, { limit });
      const patches = this.patches.listPatches(scope, { limit });
      return {
        run,
        tests: tests.tests,
        attempts: attempts.attempts,
        commands: commands.commands,
        artifacts: artifacts.artifacts,
        findings: findings.findings,
        patches: patches.patches,
        projectionTruncated: [tests, attempts, commands, artifacts, findings, patches].some(
          ({ nextCursor }) => nextCursor !== null,
        ),
      };
    } finally {
      this.db.exec("release savepoint review_projection_read");
    }
  }

  private latestAssessment(runId: string): AssessmentRow | undefined {
    return this.db.prepare(`${selectAssessments} order by sequence desc limit 1`).get(runId) as
      | AssessmentRow
      | undefined;
  }

  private validateFacts(scope: ReviewExecutionScope, assessment: ReviewAssessment): void {
    const testStates = new Set(
      (
        this.db
          .prepare(`
      select distinct json_extract(observation_json, '$.status') as status from review_tests
      where review_id = ? and coalesce(json_extract(observation_json, '$.testedSnapshotId'), ?) = ?
    `)
          .all(scope.runId, scope.sourceSnapshotId, scope.sourceSnapshotId) as Array<{
          status: string;
        }>
      ).map(({ status }) => status),
    );
    if (
      assessment.testVerdict === "passed" &&
      (!testStates.has("passed") ||
        testStates.has("failed") ||
        testStates.has("infrastructure_failed") ||
        testStates.has("incomplete"))
    )
      throw new Error(
        "Passed review test verdict requires observed passing tests and no failed or incomplete results",
      );
    if (assessment.testVerdict === "failed" && !testStates.has("failed")) {
      throw new Error("Failed review test verdict requires an observed product test failure");
    }
    if (
      assessment.testVerdict === "infrastructure_failed" &&
      !testStates.has("infrastructure_failed")
    ) {
      throw new Error("Infrastructure verdict requires a recorded infrastructure failure");
    }
    if (
      assessment.coverageStatus === "complete" &&
      !testStates.has("passed") &&
      !testStates.has("failed")
    ) {
      throw new Error("Complete review coverage requires observed tests");
    }

    const findings = this.db
      .prepare(`
      select distinct json_extract(finding_json, '$.confidence') as confidence from review_findings where review_id = ?
    `)
      .all(scope.runId) as Array<{ confidence: string }>;
    const confirmed = findings.some(({ confidence }) => confidence === "confirmed");
    const hypothesis = findings.some(({ confidence }) => confidence === "hypothesis");
    if (
      assessment.reviewVerdict !== "pending" &&
      confirmed !== (assessment.reviewVerdict === "defects_confirmed")
    ) {
      throw new Error("Review verdict must reflect confirmed findings");
    }
    if (assessment.reviewVerdict === "hypotheses_only" && !hypothesis) {
      throw new Error("Hypotheses verdict requires a recorded hypothesis");
    }

    if (assessment.evidenceStatus === "complete") {
      const completeness = this.db
        .prepare("select distinct completeness from review_artifacts where review_id = ?")
        .all(scope.runId) as Array<{ completeness: string }>;
      if (completeness.length !== 1 || completeness[0]?.completeness !== "complete") {
        throw new Error("Complete review evidence requires complete artifact references");
      }
    }
  }
}
