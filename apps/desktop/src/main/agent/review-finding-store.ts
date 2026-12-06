import type { DatabaseSync } from "node:sqlite";
import { getDatabase } from "../db/database";
import { type ReviewExecutionScope, ReviewExecutionStore } from "./review-execution-store";
import { requireReviewLedgerIdentity, withReviewLedgerWrite } from "./review-ledger-store";

const severities = ["critical", "high", "medium", "low", "info"] as const;
const confidenceLevels = ["hypothesis", "confirmed", "refuted"] as const;

type FindingLocation = { path: string; startLine: number; endLine: number };

type FindingInput = {
  findingId: string;
  title: string;
  locations: readonly FindingLocation[];
  expectedBehavior: string;
  observedBehavior: string;
  condition: string;
  impact: string;
  severity: (typeof severities)[number];
  confidence: (typeof confidenceLevels)[number];
  reproductionTestIds: readonly string[];
  evidenceArtifactIds: readonly string[];
  comparison?: { baselineTestId: string; currentTestId: string };
};

type FindingObservation = Omit<FindingInput, "findingId" | "comparison"> & {
  comparison: NonNullable<FindingInput["comparison"]> | null;
  introducedByChange: "yes" | "no" | "unknown";
};

export type ReviewFinding = FindingObservation & {
  schemaVersion: 1;
  findingId: string;
  runId: string;
  sourceSnapshotId: string;
  sequence: number;
  createdAt: string;
};

type FindingRow = Omit<ReviewFinding, keyof FindingObservation> & { findingJson: string };
type FindingsCursor = ReviewExecutionScope & { after: number; through: number };

const selectFindings = `select 1 as schemaVersion, f.id as findingId, f.review_id as runId,
  r.source_snapshot_id as sourceSnapshotId, f.sequence, f.finding_json as findingJson,
  f.created_at as createdAt from review_findings f join review_runs r on r.id = f.review_id
  where f.review_id = ?`;

function toFinding({ findingJson, ...row }: FindingRow): ReviewFinding {
  return { ...row, ...(JSON.parse(findingJson) as FindingObservation) };
}

function validateFinding(input: FindingInput): void {
  for (const value of [
    input.findingId,
    input.title,
    input.expectedBehavior,
    input.observedBehavior,
    input.condition,
    input.impact,
  ]) {
    requireReviewLedgerIdentity(value);
  }
  if (!severities.includes(input.severity) || !confidenceLevels.includes(input.confidence)) {
    throw new Error("Invalid review finding classification");
  }
  if (!Array.isArray(input.locations) || input.locations.length === 0) {
    throw new Error("Review finding requires a source location");
  }
  for (const location of input.locations as readonly FindingLocation[]) {
    if (!location || typeof location !== "object")
      throw new Error("Invalid review finding location");
    const { path, startLine, endLine } = location;
    requireReviewLedgerIdentity(path);
    if (
      /[\\:]/.test(path) ||
      path.split("/").some((part) => !part || part === "." || part === "..") ||
      !Number.isSafeInteger(startLine) ||
      !Number.isSafeInteger(endLine) ||
      startLine < 1 ||
      endLine < startLine
    ) {
      throw new Error("Invalid review finding location");
    }
  }
  if (!Array.isArray(input.reproductionTestIds) || !Array.isArray(input.evidenceArtifactIds)) {
    throw new Error("Review finding requires lists of reproduction tests and evidence artifacts");
  }
  for (const id of [...input.reproductionTestIds, ...input.evidenceArtifactIds])
    requireReviewLedgerIdentity(id);
}

/** Persists the review collector's interpretation of separately recorded execution facts. */
export class ReviewFindingStore {
  private readonly execution: ReviewExecutionStore;

  constructor(private readonly db: DatabaseSync = getDatabase()) {
    this.execution = new ReviewExecutionStore(db);
  }

  recordFinding(scope: ReviewExecutionScope, input: FindingInput): ReviewFinding {
    validateFinding(input);
    return withReviewLedgerWrite(this.db, () => {
      this.execution.getRun(scope);
      const reproductionTests = input.reproductionTestIds.map((id) =>
        this.execution.getTest(scope, id),
      );
      const reproduced = reproductionTests.some(
        (test) => test.status === "failed" && test.testedSnapshotId === scope.sourceSnapshotId,
      );
      if (input.confidence === "confirmed" && !reproduced) {
        throw new Error(
          "Confirmed finding requires a failed reproduction on the reviewed snapshot",
        );
      }
      for (const id of input.evidenceArtifactIds) this.execution.getArtifactReference(scope, id);

      const comparison = input.comparison
        ? {
            baselineTestId: input.comparison.baselineTestId,
            currentTestId: input.comparison.currentTestId,
          }
        : null;
      const observation: FindingObservation = {
        title: input.title,
        locations: input.locations.map(({ path, startLine, endLine }) => ({
          path,
          startLine,
          endLine,
        })),
        expectedBehavior: input.expectedBehavior,
        observedBehavior: input.observedBehavior,
        condition: input.condition,
        impact: input.impact,
        severity: input.severity,
        confidence: input.confidence,
        reproductionTestIds: input.reproductionTestIds,
        evidenceArtifactIds: input.evidenceArtifactIds,
        comparison,
        introducedByChange: this.attributeChange(scope, input, comparison),
      };
      const findingJson = JSON.stringify(observation);
      const previous = this.findRow(scope.runId, input.findingId);
      if (previous) {
        if (previous.findingJson !== findingJson) throw new Error("Conflicting review finding ID");
        return toFinding(previous);
      }

      const inserted = this.db
        .prepare(`
        insert into review_findings (id, review_id, sequence, finding_json, created_at)
        values (?, ?, (select coalesce(max(sequence), 0) + 1 from review_findings where review_id = ?), ?, ?)
        on conflict(id) do nothing
      `)
        .run(input.findingId, scope.runId, scope.runId, findingJson, new Date().toISOString());
      if (inserted.changes !== 1)
        throw new Error("Review finding is unavailable in the requested scope");
      return this.getFinding(scope, input.findingId);
    });
  }

  getFinding(scope: ReviewExecutionScope, findingId: string): ReviewFinding {
    this.execution.getRun(scope);
    const row = this.findRow(scope.runId, findingId);
    if (!row) throw new Error("Review finding is unavailable in the requested scope");
    return toFinding(row);
  }

  listFindings(
    scope: ReviewExecutionScope,
    options: { limit?: number; cursor?: FindingsCursor } = {},
  ) {
    this.execution.getRun(scope);
    const { limit = 100, cursor } = options;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      throw new Error("Invalid review finding page size");
    const latest = this.db
      .prepare(
        "select coalesce(max(sequence), 0) as sequence from review_findings where review_id = ?",
      )
      .get(scope.runId) as { sequence: number };
    const through = cursor?.through ?? latest.sequence;
    if (
      cursor &&
      (cursor.runId !== scope.runId ||
        cursor.originSessionId !== scope.originSessionId ||
        cursor.originAgentRunId !== scope.originAgentRunId ||
        cursor.sourceSnapshotId !== scope.sourceSnapshotId ||
        cursor.sessionScope !== scope.sessionScope ||
        !Number.isSafeInteger(cursor.after) ||
        !Number.isSafeInteger(through) ||
        cursor.after < 1 ||
        cursor.after >= through ||
        through > latest.sequence)
    )
      throw new Error("Invalid review finding cursor");
    const rows = this.db
      .prepare(
        `${selectFindings} and f.sequence > ? and f.sequence <= ? order by f.sequence limit ?`,
      )
      .all(scope.runId, cursor?.after ?? 0, through, limit) as FindingRow[];
    const last = rows.at(-1);
    const nextCursor =
      last && last.sequence < through ? { ...scope, after: last.sequence, through } : null;
    return { findings: rows.map(toFinding), nextCursor };
  }

  private findRow(runId: string, findingId: string): FindingRow | undefined {
    return this.db.prepare(`${selectFindings} and f.id = ?`).get(runId, findingId) as
      | FindingRow
      | undefined;
  }

  private attributeChange(
    scope: ReviewExecutionScope,
    input: FindingInput,
    comparison: FindingObservation["comparison"],
  ): FindingObservation["introducedByChange"] {
    if (!comparison) return "unknown";
    const baseline = this.execution.getTest(scope, comparison.baselineTestId);
    const current = this.execution.getTest(scope, comparison.currentTestId);
    if (
      input.confidence !== "confirmed" ||
      !input.reproductionTestIds.includes(current.testId) ||
      baseline.phase !== "before" ||
      baseline.testedSnapshotId === scope.sourceSnapshotId ||
      current.testedSnapshotId !== scope.sourceSnapshotId ||
      current.status !== "failed" ||
      baseline.scenarioId === null ||
      baseline.scenarioId !== current.scenarioId ||
      baseline.framework !== current.framework ||
      !baseline.criterionIds.some((id) => current.criterionIds.includes(id))
    )
      return "unknown";
    if (baseline.status === "passed") return "yes";
    if (
      baseline.status === "failed" &&
      baseline.assertionSummary &&
      baseline.assertionSummary === current.assertionSummary
    )
      return "no";
    return "unknown";
  }
}
