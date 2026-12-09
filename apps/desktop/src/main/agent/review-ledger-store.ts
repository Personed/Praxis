import type { DatabaseSync } from "node:sqlite";
import type { ReviewAssessment } from "../../shared/review-delivery";
import { getDatabase } from "../db/database";
import { captureReviewHistory } from "./review-history-store";

const cancellable = [
  "queued",
  "snapshotting",
  "preparing",
  "running",
  "collecting",
  "blocked",
] as const;

const transitions = {
  admitted: { from: ["queued"], to: "snapshotting" },
  snapshot_persisted: { from: ["snapshotting"], to: "preparing" },
  snapshot_failed: { from: ["snapshotting"], to: "failed" },
  environment_ready: { from: ["preparing"], to: "running" },
  preparation_failed: { from: ["preparing"], to: "failed" },
  preparation_blocked: { from: ["preparing"], to: "blocked" },
  execution_infrastructure_failed: { from: ["running"], to: "failed" },
  execution_blocked: { from: ["running"], to: "blocked" },
  execution_settled: { from: ["running"], to: "collecting" },
  collection_completed: { from: ["collecting"], to: "completed" },
  collection_failed: { from: ["collecting"], to: "failed" },
  blocker_resolved: { from: ["blocked"], to: "preparing" },
  cancel_requested: { from: cancellable, to: "cancelling" },
  cancel_confirmed: { from: ["cancelling"], to: "cancelled" },
} as const;

type Transition = (typeof transitions)[keyof typeof transitions];
export type ReviewExecutionStatus = Transition["from"][number] | Transition["to"];
type FailureEvent =
  | "snapshot_failed"
  | "preparation_failed"
  | "preparation_blocked"
  | "execution_infrastructure_failed"
  | "execution_blocked"
  | "collection_failed";

export type ReviewLifecycleChange =
  | { type: "snapshot_persisted"; contextSnapshotId: string; sourceSnapshotId: string }
  | { type: "environment_ready"; childSessionId: string }
  | { type: FailureEvent; reasonCode: string }
  | {
      type: Exclude<
        keyof typeof transitions,
        FailureEvent | "snapshot_persisted" | "environment_ready"
      >;
    };

export const reviewOriginKinds = ["agent_tool_invocation", "workspace_review_action"] as const;
export type ReviewOriginKind = (typeof reviewOriginKinds)[number];

export type ReviewLedgerScope = {
  runId: string;
  originSessionId: string;
  originAgentRunId: string | null;
};

export const reviewModelSelectionSources = [
  "origin-session-user-selection",
  "origin-session-probe-controlled",
] as const;
export type ReviewAdmissionModelSelectionSource = (typeof reviewModelSelectionSources)[number];
export type ReviewModelSelectionSource =
  | ReviewAdmissionModelSelectionSource
  | "origin-session-legacy-unclassified";

type ReviewModelSelection = {
  providerId: string;
  modelId: string;
  effortId: string;
  source: ReviewAdmissionModelSelectionSource;
};

export type ReviewAdmission = ReviewLedgerScope & {
  originKind: ReviewOriginKind;
  originMessageId: string | null;
  originRequestEventCursor: number | null;
  workspaceId: string;
  mode: string;
  modelSelection: ReviewModelSelection;
  environmentProfileId: string;
  policySnapshotId: string;
};

export type ReviewRun = Omit<ReviewAdmission, "modelSelection"> &
  ReviewAssessment & {
    schemaVersion: 1;
    modelSelection: Omit<ReviewModelSelection, "source"> & {
      source: ReviewModelSelectionSource;
      fallback: "forbidden";
    };
    contextSnapshotId: string | null;
    sourceSnapshotId: string | null;
    childSessionId: string | null;
    executionStatus: ReviewExecutionStatus;
    patchStatus: "not_requested" | "proposed" | "applied" | "rejected" | "failed";
    createdAt: string;
    updatedAt: string;
    lifecycleSequence: number;
  };

export type ReviewLifecycleEvent = {
  schemaVersion: 1;
  runId: string;
  sequence: number;
  id: string;
  from: ReviewExecutionStatus | null;
  to: ReviewExecutionStatus;
  change: ReviewLifecycleChange | { type: "queued" };
  createdAt: string;
};

type LifecycleRow = Omit<ReviewLifecycleEvent, "change" | "schemaVersion"> & { eventJson: string };
type RunRow = Omit<ReviewRun, "modelSelection"> &
  Omit<ReviewModelSelection, "source"> & { modelSelectionSource: ReviewModelSelectionSource };
type LifecycleCursor = ReviewLedgerScope & { after: number; through: number };

const selectRun = `
  select r.id as runId, r.schema_version as schemaVersion,
    r.origin_kind as originKind, r.origin_session_id as originSessionId,
    r.origin_agent_run_id as originAgentRunId, r.origin_message_id as originMessageId,
    r.origin_request_event_cursor as originRequestEventCursor, r.workspace_id as workspaceId, r.mode,
    r.provider_id as providerId, r.model_id as modelId, r.effort_id as effortId,
    r.model_selection_source as modelSelectionSource,
    r.environment_profile_id as environmentProfileId, r.policy_snapshot_id as policySnapshotId,
    r.context_snapshot_id as contextSnapshotId, r.source_snapshot_id as sourceSnapshotId,
    r.child_session_id as childSessionId, r.review_verdict as reviewVerdict,
    r.coverage_status as coverageStatus, r.test_verdict as testVerdict,
    r.evidence_status as evidenceStatus, r.patch_status as patchStatus,
    r.created_at as createdAt, e.created_at as updatedAt, e.to_status as executionStatus,
    e.sequence as lifecycleSequence
  from review_runs r join review_lifecycle_events e on e.review_id = r.id
`;

const selectEvent = `select review_id as runId, sequence, id, from_status as "from",
  to_status as "to", event_json as eventJson, created_at as createdAt from review_lifecycle_events`;

function readEvent({ eventJson, ...row }: LifecycleRow): ReviewLifecycleEvent {
  return { schemaVersion: 1, ...row, change: JSON.parse(eventJson) };
}

function readRun(row: RunRow): ReviewRun {
  const { providerId, modelId, effortId, modelSelectionSource, ...run } = row;
  return {
    ...run,
    modelSelection: {
      providerId,
      modelId,
      effortId,
      source: modelSelectionSource,
      fallback: "forbidden",
    },
  };
}

export function requireReviewLedgerIdentity(value: string | null | undefined): void {
  if (typeof value !== "string" || value.trim().length === 0 || value.includes("\0")) {
    throw new Error("Missing or invalid review ledger identity");
  }
}

export function withReviewLedgerWrite<T>(db: DatabaseSync, operation: () => T): T {
  const nested = db.isTransaction;
  db.exec(nested ? "savepoint review_ledger_write" : "begin immediate");
  try {
    const result = operation();
    db.exec(nested ? "release review_ledger_write" : "commit");
    return result;
  } catch (error) {
    if (db.isTransaction) {
      db.exec(nested ? "rollback to review_ledger_write; release review_ledger_write" : "rollback");
    }
    throw error;
  }
}

function encodeChange(change: ReviewLifecycleChange): string {
  switch (change.type) {
    case "snapshot_persisted":
      requireReviewLedgerIdentity(change.contextSnapshotId);
      requireReviewLedgerIdentity(change.sourceSnapshotId);
      return JSON.stringify({
        type: change.type,
        contextSnapshotId: change.contextSnapshotId,
        sourceSnapshotId: change.sourceSnapshotId,
      });
    case "environment_ready":
      requireReviewLedgerIdentity(change.childSessionId);
      return JSON.stringify({ type: change.type, childSessionId: change.childSessionId });
    case "snapshot_failed":
    case "preparation_blocked":
    case "preparation_failed":
    case "execution_blocked":
    case "execution_infrastructure_failed":
    case "collection_failed":
      if (
        typeof change.reasonCode !== "string" ||
        !/^[a-z][a-z0-9_]{0,63}$/.test(change.reasonCode)
      ) {
        throw new Error("Review failure or blocker requires a reason code");
      }
      return JSON.stringify({ type: change.type, reasonCode: change.reasonCode });
    default:
      return JSON.stringify({ type: change.type });
  }
}

/** The sidecar's writer for the review lifecycle. Agent runs and events supply origin provenance. */
export class ReviewLedgerStore {
  constructor(private readonly db: DatabaseSync = getDatabase()) {}

  admit(input: ReviewAdmission): ReviewRun {
    const { providerId, modelId, effortId, source } = input.modelSelection;
    if (!reviewModelSelectionSources.includes(source)) {
      throw new Error("Review model selection requires an explicit auditable origin category");
    }
    for (const value of [
      input.runId,
      input.originSessionId,
      input.workspaceId,
      input.mode,
      providerId,
      modelId,
      effortId,
      input.environmentProfileId,
      input.policySnapshotId,
    ]) {
      requireReviewLedgerIdentity(value);
    }
    if (!reviewOriginKinds.includes(input.originKind)) {
      throw new Error("Review origin requires a supported origin kind");
    }
    if (input.originKind === "agent_tool_invocation") {
      requireReviewLedgerIdentity(input.originAgentRunId);
      requireReviewLedgerIdentity(input.originMessageId);
      if (input.originRequestEventCursor !== null) {
        throw new Error("Agent-tool review origin cannot reference a workspace action event");
      }
    } else {
      if (input.originAgentRunId !== null || input.originMessageId !== null) {
        throw new Error("Workspace review action origin cannot reference an agent run or message");
      }
      if (
        !Number.isSafeInteger(input.originRequestEventCursor) ||
        (input.originRequestEventCursor ?? 0) < 1
      ) {
        throw new Error("Workspace review action requires a factual request event cursor");
      }
    }

    return withReviewLedgerWrite(this.db, () => {
      const existing = this.findRun(input);
      if (existing) {
        if (
          existing.originKind !== input.originKind ||
          existing.originMessageId !== input.originMessageId ||
          existing.originRequestEventCursor !== input.originRequestEventCursor ||
          existing.workspaceId !== input.workspaceId ||
          existing.mode !== input.mode ||
          existing.modelSelection.providerId !== providerId ||
          existing.modelSelection.modelId !== modelId ||
          existing.modelSelection.effortId !== effortId ||
          existing.modelSelection.source !== source ||
          existing.environmentProfileId !== input.environmentProfileId ||
          existing.policySnapshotId !== input.policySnapshotId
        ) {
          throw new Error("Review admission conflicts with the recorded origin or selection");
        }
        return existing;
      }

      const origin =
        input.originKind === "agent_tool_invocation"
          ? this.db
              .prepare(`
              select 1 from agent_runs r join agent_sessions s on s.id = r.session_id
              where r.id = ? and s.id = ? and s.workspace_id = ?
                and (r.user_message_id = ? or exists (
                  select 1 from agent_events e where e.session_id = s.id and e.run_id = r.id
                    and e.type = 'message.started' and e.message_id = ?
                ))
            `)
              .get(
                input.originAgentRunId,
                input.originSessionId,
                input.workspaceId,
                input.originMessageId,
                input.originMessageId,
              )
          : this.db
              .prepare(`
              select 1 from agent_sessions s join agent_events e on e.session_id = s.id
              where s.id = ? and s.workspace_id = ? and e.rowid = ? and e.type = 'review.requested'
                and json_extract(e.payload_json, '$.workspaceId') = ?
                and json_extract(e.payload_json, '$.mode') = ?
            `)
              .get(
                input.originSessionId,
                input.workspaceId,
                input.originRequestEventCursor,
                input.workspaceId,
                input.mode,
              );
      if (!origin) throw new Error("Review origin is unavailable in the requested scope");

      const at = new Date().toISOString();
      const inserted = this.db
        .prepare(`
        insert into review_runs (
          id, origin_kind, origin_session_id, origin_agent_run_id, origin_message_id,
          origin_request_event_cursor, workspace_id, mode,
          provider_id, model_id, effort_id, model_selection_source,
          environment_profile_id, policy_snapshot_id, created_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(id) do nothing
      `)
        .run(
          input.runId,
          input.originKind,
          input.originSessionId,
          input.originAgentRunId,
          input.originMessageId,
          input.originRequestEventCursor,
          input.workspaceId,
          input.mode,
          providerId,
          modelId,
          effortId,
          source,
          input.environmentProfileId,
          input.policySnapshotId,
          at,
        );
      if (inserted.changes !== 1)
        throw new Error("Review origin is unavailable in the requested scope");

      captureReviewHistory(this.db, input);
      this.insertEvent(input.runId, 1, "queued", null, "queued", '{"type":"queued"}', at);
      return this.getRun(input);
    });
  }

  getRun(scope: ReviewLedgerScope): ReviewRun {
    const run = this.findRun(scope);
    if (!run) throw new Error("Review origin is unavailable in the requested scope");
    return run;
  }

  transition(
    scope: ReviewLedgerScope,
    input: { id: string; afterSequence: number; change: ReviewLifecycleChange },
  ): ReviewLifecycleEvent {
    requireReviewLedgerIdentity(input.id);
    if (!Object.hasOwn(transitions, input.change.type))
      throw new Error("Unknown review transition");
    const eventJson = encodeChange(input.change);

    return withReviewLedgerWrite(this.db, () => {
      const run = this.getRun(scope);
      const prior = this.db
        .prepare(`${selectEvent} where review_id = ? and id = ?`)
        .get(run.runId, input.id) as LifecycleRow | undefined;
      if (prior) {
        if (prior.eventJson !== eventJson || prior.sequence !== input.afterSequence + 1) {
          throw new Error("Review lifecycle event ID was already used for a different change");
        }
        return readEvent(prior);
      }

      if (run.lifecycleSequence !== input.afterSequence) throw new Error("Stale review transition");
      const rule: { from: readonly ReviewExecutionStatus[]; to: ReviewExecutionStatus } =
        transitions[input.change.type];
      if (!rule.from.includes(run.executionStatus)) {
        throw new Error(
          `Invalid review transition from ${run.executionStatus}: ${input.change.type}`,
        );
      }

      this.bindExecutionIdentity(run, input.change);
      return this.insertEvent(
        run.runId,
        run.lifecycleSequence + 1,
        input.id,
        run.executionStatus,
        rule.to,
        eventJson,
        new Date().toISOString(),
      );
    });
  }

  listLifecycle(
    scope: ReviewLedgerScope,
    options: { limit?: number; cursor?: LifecycleCursor } = {},
  ): { events: ReviewLifecycleEvent[]; nextCursor: LifecycleCursor | null } {
    const run = this.getRun(scope);
    const { limit = 100, cursor } = options;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw new Error("Invalid review ledger page size");
    }
    if (
      cursor &&
      (cursor.runId !== run.runId ||
        cursor.originSessionId !== run.originSessionId ||
        cursor.originAgentRunId !== run.originAgentRunId ||
        !Number.isSafeInteger(cursor.after) ||
        !Number.isSafeInteger(cursor.through) ||
        cursor.after < 1 ||
        cursor.after >= cursor.through ||
        cursor.through > run.lifecycleSequence)
    ) {
      throw new Error("Invalid review ledger cursor");
    }

    const through = cursor?.through ?? run.lifecycleSequence;
    const events = (
      this.db
        .prepare(`${selectEvent}
      where review_id = (
        select id from review_runs where id = ? and origin_session_id = ? and origin_agent_run_id is ?
      ) and sequence > ? and sequence <= ? order by sequence limit ?
    `)
        .all(
          run.runId,
          run.originSessionId,
          run.originAgentRunId,
          cursor?.after ?? 0,
          through,
          limit,
        ) as LifecycleRow[]
    ).map(readEvent);
    const last = events.at(-1);
    const nextCursor =
      last && last.sequence < through
        ? {
            runId: run.runId,
            originSessionId: run.originSessionId,
            originAgentRunId: run.originAgentRunId,
            after: last.sequence,
            through,
          }
        : null;
    return { events, nextCursor };
  }

  /** Resolve the durable admitted row by its global run id before narrowing to an origin scope. */
  getRunById(runId: string): ReviewRun {
    requireReviewLedgerIdentity(runId);
    const row = this.db
      .prepare(`${selectRun} where r.id = ? order by e.sequence desc limit 1`)
      .get(runId) as RunRow | undefined;
    if (!row) throw new Error("Review run is unavailable");
    return readRun(row);
  }

  private findRun(scope: ReviewLedgerScope): ReviewRun | undefined {
    const row = this.db
      .prepare(
        `${selectRun} where r.id = ? and r.origin_session_id = ? and r.origin_agent_run_id is ?
        order by e.sequence desc limit 1`,
      )
      .get(scope.runId, scope.originSessionId, scope.originAgentRunId) as RunRow | undefined;
    return row ? readRun(row) : undefined;
  }

  private bindExecutionIdentity(run: ReviewRun, change: ReviewLifecycleChange): void {
    if (change.type === "snapshot_persisted") {
      this.db
        .prepare(
          "update review_runs set context_snapshot_id = ?, source_snapshot_id = ? where id = ?",
        )
        .run(change.contextSnapshotId, change.sourceSnapshotId, run.runId);
    }
    if (change.type === "environment_ready") {
      const child = this.db
        .prepare(`
        select 1 from agent_sessions s where s.id = ? and s.parent_session_id = ? and s.workspace_id = ?
          and not exists (select 1 from review_runs r where r.child_session_id = s.id and r.id != ?)
      `)
        .get(change.childSessionId, run.originSessionId, run.workspaceId, run.runId);
      if (!child || (run.childSessionId !== null && run.childSessionId !== change.childSessionId)) {
        throw new Error("Review child session is unavailable in the requested scope");
      }
      this.db
        .prepare("update review_runs set child_session_id = ? where id = ?")
        .run(change.childSessionId, run.runId);
    }
  }

  private insertEvent(
    runId: string,
    sequence: number,
    id: string,
    from: ReviewExecutionStatus | null,
    to: ReviewExecutionStatus,
    eventJson: string,
    createdAt: string,
  ): ReviewLifecycleEvent {
    this.db
      .prepare(`
      insert into review_lifecycle_events (review_id, sequence, id, from_status, to_status, event_json, created_at)
      values (?, ?, ?, ?, ?, ?, ?)
    `)
      .run(runId, sequence, id, from, to, eventJson, createdAt);
    return readEvent({ runId, sequence, id, from, to, eventJson, createdAt });
  }
}
