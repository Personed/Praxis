import type { DatabaseSync } from "node:sqlite";
import { getDatabase } from "../db/database";
import { type ReviewExecutionScope, ReviewExecutionStore } from "./review-execution-store";
import { ReviewFindingStore } from "./review-finding-store";
import { requireReviewLedgerIdentity, withReviewLedgerWrite } from "./review-ledger-store";

type PatchInput = {
  patchId: string;
  findingId: string;
  baseSnapshotId: string;
  resultSnapshotId: string;
  preconditionHash: string;
};

type PatchOutcome =
  | { status: "applied"; observedSnapshotId: string }
  | { status: "rejected" | "failed"; observedSnapshotId?: never };

type PatchRow = PatchInput & {
  schemaVersion: 1;
  runId: string;
  sequence: number;
  status: "proposed" | PatchOutcome["status"];
  observedSnapshotId: string | null;
  createdAt: string;
  settledAt: string | null;
};

export type ReviewPatchReference = PatchRow & { requiresRevalidation: boolean };
type PatchCursor = ReviewExecutionScope & { after: number; through: number };

const selectPatches = `select 1 as schemaVersion, p.id as patchId, p.review_id as runId, p.finding_id as findingId,
  p.sequence, p.base_snapshot_id as baseSnapshotId, p.result_snapshot_id as resultSnapshotId,
  p.precondition_hash as preconditionHash, p.created_at as createdAt, coalesce(o.status, 'proposed') as status,
  o.observed_snapshot_id as observedSnapshotId, o.settled_at as settledAt
  from review_patches p left join review_patch_outcomes o on o.patch_id = p.id where p.review_id = ?`;

function toPatch(row: PatchRow): ReviewPatchReference {
  return {
    ...row,
    requiresRevalidation:
      row.status === "applied" && row.observedSnapshotId !== row.resultSnapshotId,
  };
}

/** Records patch identity and the patch owner's observed outcome. */
export class ReviewPatchStore {
  private readonly execution: ReviewExecutionStore;
  private readonly findings: ReviewFindingStore;

  constructor(private readonly db: DatabaseSync = getDatabase()) {
    this.execution = new ReviewExecutionStore(db);
    this.findings = new ReviewFindingStore(db);
  }

  recordProposal(scope: ReviewExecutionScope, input: PatchInput): ReviewPatchReference {
    for (const value of [
      input.patchId,
      input.findingId,
      input.baseSnapshotId,
      input.resultSnapshotId,
    ]) {
      requireReviewLedgerIdentity(value);
    }
    if (input.baseSnapshotId !== scope.sourceSnapshotId)
      throw new Error("Review patch base must match the reviewed snapshot");
    if (
      typeof input.preconditionHash !== "string" ||
      !/^[0-9a-f]{64}$/.test(input.preconditionHash)
    ) {
      throw new Error("Invalid review patch precondition hash");
    }
    return withReviewLedgerWrite(this.db, () => {
      this.findings.getFinding(scope, input.findingId);
      const previous = this.findPatch(scope.runId, input.patchId);
      if (previous) {
        if (
          previous.findingId !== input.findingId ||
          previous.baseSnapshotId !== input.baseSnapshotId ||
          previous.resultSnapshotId !== input.resultSnapshotId ||
          previous.preconditionHash !== input.preconditionHash
        ) {
          throw new Error("Conflicting review patch ID");
        }
        return toPatch(previous);
      }
      const inserted = this.db
        .prepare(`
        insert into review_patches (id, review_id, finding_id, sequence, base_snapshot_id, result_snapshot_id, precondition_hash, created_at)
        values (?, ?, ?, (select coalesce(max(sequence), 0) + 1 from review_patches where review_id = ?), ?, ?, ?, ?)
        on conflict(id) do nothing
      `)
        .run(
          input.patchId,
          scope.runId,
          input.findingId,
          scope.runId,
          input.baseSnapshotId,
          input.resultSnapshotId,
          input.preconditionHash,
          new Date().toISOString(),
        );
      if (inserted.changes !== 1)
        throw new Error("Review patch is unavailable in the requested scope");
      this.updateRunPatchStatus(scope.runId);
      return this.getPatch(scope, input.patchId);
    });
  }

  recordOutcome(
    scope: ReviewExecutionScope,
    ref: Pick<PatchInput, "patchId" | "preconditionHash">,
    outcome: PatchOutcome,
  ): ReviewPatchReference {
    const { status, observedSnapshotId = null } = outcome;
    if (status === "applied") requireReviewLedgerIdentity(outcome.observedSnapshotId);
    else if ((status !== "rejected" && status !== "failed") || observedSnapshotId !== null) {
      throw new Error("Invalid review patch outcome");
    }
    return withReviewLedgerWrite(this.db, () => {
      const patch = this.getPatch(scope, ref.patchId);
      if (patch.preconditionHash !== ref.preconditionHash)
        throw new Error("Review patch precondition does not match");
      if (patch.status !== "proposed") {
        if (patch.status !== status || patch.observedSnapshotId !== observedSnapshotId) {
          throw new Error("Review patch already settled with another outcome");
        }
        return patch;
      }
      this.db
        .prepare(`insert into review_patch_outcomes (patch_id, status, observed_snapshot_id, settled_at)
        values (?, ?, ?, ?)`)
        .run(patch.patchId, status, observedSnapshotId, new Date().toISOString());
      this.updateRunPatchStatus(scope.runId);
      return this.getPatch(scope, patch.patchId);
    });
  }

  getPatch(scope: ReviewExecutionScope, patchId: string): ReviewPatchReference {
    this.execution.getRun(scope);
    const row = this.findPatch(scope.runId, patchId);
    if (!row) throw new Error("Review patch is unavailable in the requested scope");
    return toPatch(row);
  }

  listPatches(scope: ReviewExecutionScope, options: { limit?: number; cursor?: PatchCursor } = {}) {
    this.execution.getRun(scope);
    const { limit = 100, cursor } = options;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      throw new Error("Invalid review patch page size");
    const latest = this.db
      .prepare(
        "select coalesce(max(sequence), 0) as sequence from review_patches where review_id = ?",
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
      throw new Error("Invalid review patch cursor");
    const rows = this.db
      .prepare(
        `${selectPatches} and p.sequence > ? and p.sequence <= ? order by p.sequence limit ?`,
      )
      .all(scope.runId, cursor?.after ?? 0, through, limit) as PatchRow[];
    const last = rows.at(-1);
    const nextCursor =
      last && last.sequence < through ? { ...scope, after: last.sequence, through } : null;
    return { patches: rows.map(toPatch), nextCursor };
  }

  private findPatch(runId: string, patchId: string): PatchRow | undefined {
    return this.db.prepare(`${selectPatches} and p.id = ?`).get(runId, patchId) as
      | PatchRow
      | undefined;
  }

  private updateRunPatchStatus(runId: string): void {
    this.db
      .prepare(`update review_runs set patch_status = (
      select coalesce(o.status, 'proposed') from review_patches p
      left join review_patch_outcomes o on o.patch_id = p.id where p.review_id = review_runs.id
      order by case o.status when 'failed' then 1 when 'rejected' then 2 when 'applied' then 3 else 0 end limit 1
    ) where id = ?`)
      .run(runId);
  }
}
