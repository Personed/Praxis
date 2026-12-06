import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { getDatabase } from "../db/database";
import {
  type ReviewLedgerScope,
  ReviewLedgerStore,
  type ReviewRun,
  requireReviewLedgerIdentity,
  withReviewLedgerWrite,
} from "./review-ledger-store";

export type ReviewExecutionScope = ReviewLedgerScope & {
  sourceSnapshotId: string;
  sessionScope: string;
};

const attemptOutcomes = ["completed", "failed", "interrupted", "cancelled"] as const;
type AttemptOutcome = (typeof attemptOutcomes)[number];

export type ReviewAttempt = {
  schemaVersion: 1;
  runId: string;
  sourceSnapshotId: string;
  attemptId: string;
  sequence: number;
  retryOfAttemptId: string | null;
  state: "running" | AttemptOutcome;
  startedAt: string;
  endedAt: string | null;
};

const commandOutcomes = ["observed_success", "observed_failed", "blocked", "cancelled"] as const;
type CommandOutcome = (typeof commandOutcomes)[number];

type CommandReference = { commandId: string; intentHash: string };
type CommandSettlement = { state: CommandOutcome; exitCode?: number; reasonCode?: string };

type CommandIntent = {
  commandId: string;
  attemptId: string;
  tool: string;
  cwd: string;
  /** Exact serialized arguments to be supplied to the tool. Only their digest is persisted. */
  argumentsBytes: Uint8Array;
};

export type ReviewCommand = CommandReference & {
  schemaVersion: 1;
  runId: string;
  sourceSnapshotId: string;
  attemptId: string;
  sequence: number;
  sessionScope: string;
  tool: string;
  cwd: string;
  argumentsHash: string;
  intendedAt: string;
  dispatchClaimedAt: string | null;
  dispatchedAt: string | null;
  settledAt: string | null;
  exitCode: number | null;
  reasonCode: string | null;
  resultState: "pending" | "uncertain" | CommandOutcome;
  automaticReplayAllowed: false;
};

type CommandRow = Omit<ReviewCommand, "automaticReplayAllowed">;
type PageTable = "review_attempts" | "review_commands";
type ExecutionCursor = Pick<ReviewExecutionScope, "runId" | "sourceSnapshotId" | "sessionScope"> & {
  table: PageTable;
  after: number;
  through: number;
};
type PageOptions = { limit?: number; cursor?: ExecutionCursor };

const executionScope = `r.id = ? and r.origin_session_id = ? and r.origin_agent_run_id = ?
  and r.source_snapshot_id = ? and r.child_session_id = ?`;

function scopeParams(scope: ReviewExecutionScope): string[] {
  return [
    scope.runId,
    scope.originSessionId,
    scope.originAgentRunId,
    scope.sourceSnapshotId,
    scope.sessionScope,
  ];
}

const selectAttempts = `
  select 1 as schemaVersion, r.id as runId, r.source_snapshot_id as sourceSnapshotId,
    a.id as attemptId, a.sequence, a.retry_of_attempt_id as retryOfAttemptId,
    coalesce(s.state, 'running') as state, a.started_at as startedAt, s.ended_at as endedAt
  from review_attempts a join review_runs r on r.id = a.review_id
  left join review_attempt_settlements s on s.attempt_id = a.id
  where ${executionScope}`;

const selectCommands = `
  select 1 as schemaVersion, r.id as runId, r.source_snapshot_id as sourceSnapshotId,
    c.id as commandId, c.attempt_id as attemptId, c.sequence, r.child_session_id as sessionScope,
    c.tool, c.cwd, c.arguments_hash as argumentsHash, c.intent_hash as intentHash,
    c.intended_at as intendedAt, claim.created_at as dispatchClaimedAt,
    dispatch.created_at as dispatchedAt, result.created_at as settledAt,
    result.exit_code as exitCode, result.reason_code as reasonCode,
    coalesce(result.result_state, case when claim.command_id is null then 'pending' else 'uncertain' end) as resultState
  from review_commands c join review_runs r on r.id = c.review_id
  left join review_command_events claim on claim.command_id = c.id and claim.phase = 'dispatch_claimed'
  left join review_command_events dispatch on dispatch.command_id = c.id and dispatch.phase = 'dispatched'
  left join review_command_events result on result.command_id = c.id and result.phase = 'settled'
  where ${executionScope}`;

function toCommand(row: CommandRow): ReviewCommand {
  return { ...row, automaticReplayAllowed: false };
}

function hashIntent(scope: ReviewExecutionScope, input: CommandIntent) {
  for (const value of [input.commandId, input.attemptId, input.tool, input.cwd]) {
    requireReviewLedgerIdentity(value);
  }
  const argumentsHash = createHash("sha256").update(input.argumentsBytes).digest("hex");
  const intentHash = createHash("sha256")
    .update(
      JSON.stringify([
        1,
        ...scopeParams(scope),
        input.commandId,
        input.attemptId,
        input.tool,
        input.cwd,
        argumentsHash,
      ]),
    )
    .digest("hex");
  return { argumentsHash, intentHash };
}

function validateSettlement(outcome: CommandSettlement): void {
  if (!commandOutcomes.includes(outcome.state)) throw new Error("Invalid review command outcome");
  const requiresReason = outcome.state === "blocked" || outcome.state === "cancelled";
  if (
    (requiresReason && !outcome.reasonCode) ||
    (outcome.reasonCode !== undefined &&
      (typeof outcome.reasonCode !== "string" ||
        !/^[a-z][a-z0-9_]{0,63}$/.test(outcome.reasonCode)))
  ) {
    throw new Error("Invalid review command reason code");
  }
  const code = outcome.exitCode;
  if (
    code !== undefined &&
    (!Number.isSafeInteger(code) ||
      requiresReason ||
      (outcome.state === "observed_success") !== (code === 0))
  ) {
    throw new Error("Exit code does not match the review command outcome");
  }
}

/** Durable facts for a review execution. The runner owns dispatch and observation. */
export class ReviewExecutionStore {
  private readonly lifecycle: ReviewLedgerStore;

  constructor(private readonly db: DatabaseSync = getDatabase()) {
    this.lifecycle = new ReviewLedgerStore(db);
  }

  startAttempt(
    scope: ReviewExecutionScope,
    input: { attemptId: string; retryOfAttemptId?: string },
  ): ReviewAttempt {
    requireReviewLedgerIdentity(input.attemptId);
    return withReviewLedgerWrite(this.db, () => {
      const run = this.requireScope(scope);
      const retryOfAttemptId = input.retryOfAttemptId ?? null;
      const previous = this.findAttempt(scope, input.attemptId);
      if (previous) {
        if (previous.retryOfAttemptId !== retryOfAttemptId)
          throw new Error("Conflicting review attempt ID");
        return previous;
      }
      this.requireRunning(run);

      const latest = this.db
        .prepare(`${selectAttempts} order by a.sequence desc limit 1`)
        .get(...scopeParams(scope)) as ReviewAttempt | undefined;
      if (latest?.state === "running") throw new Error("A review attempt is already running");
      if (retryOfAttemptId !== null) this.getAttempt(scope, retryOfAttemptId);

      const inserted = this.db
        .prepare(`
        insert into review_attempts (id, review_id, sequence, retry_of_attempt_id, started_at)
        values (?, ?, ?, ?, ?) on conflict(id) do nothing
      `)
        .run(
          input.attemptId,
          run.runId,
          (latest?.sequence ?? 0) + 1,
          retryOfAttemptId,
          new Date().toISOString(),
        );
      if (inserted.changes !== 1)
        throw new Error("Review attempt is unavailable in the requested scope");
      return this.getAttempt(scope, input.attemptId);
    });
  }

  finishAttempt(
    scope: ReviewExecutionScope,
    attemptId: string,
    state: AttemptOutcome,
  ): ReviewAttempt {
    if (!attemptOutcomes.includes(state)) throw new Error("Invalid review attempt outcome");
    return withReviewLedgerWrite(this.db, () => {
      const attempt = this.getAttempt(scope, attemptId);
      if (attempt.state === state) return attempt;
      if (attempt.state !== "running")
        throw new Error("Review attempt already settled with another outcome");
      if (state === "completed" && this.hasUnsettledCommands(attempt)) {
        throw new Error("Review attempt has unsettled commands");
      }

      this.db
        .prepare(
          "insert into review_attempt_settlements (attempt_id, state, ended_at) values (?, ?, ?)",
        )
        .run(attemptId, state, new Date().toISOString());
      return this.getAttempt(scope, attemptId);
    });
  }

  getAttempt(scope: ReviewExecutionScope, attemptId: string): ReviewAttempt {
    const attempt = this.findAttempt(scope, attemptId);
    if (!attempt) throw new Error("Review attempt is unavailable in the requested scope");
    return attempt;
  }

  recordIntent(scope: ReviewExecutionScope, input: CommandIntent): ReviewCommand {
    const { argumentsHash, intentHash } = hashIntent(scope, input);
    return withReviewLedgerWrite(this.db, () => {
      const run = this.requireScope(scope);
      const prior = this.findCommand(scope, input.commandId);
      if (prior) {
        if (prior.intentHash !== intentHash)
          throw new Error("Review command ID already used for a different intent");
        return prior;
      }
      this.requireRunning(run);
      this.requireRunningAttempt(scope, input.attemptId);

      const inserted = this.db
        .prepare(`
        insert into review_commands (id, review_id, attempt_id, sequence, tool, cwd, arguments_hash, intent_hash, intended_at)
        values (?, ?, ?, (select coalesce(max(sequence), 0) + 1 from review_commands where review_id = ?), ?, ?, ?, ?, ?)
        on conflict(id) do nothing
      `)
        .run(
          input.commandId,
          run.runId,
          input.attemptId,
          run.runId,
          input.tool,
          input.cwd,
          argumentsHash,
          intentHash,
          new Date().toISOString(),
        );
      if (inserted.changes !== 1)
        throw new Error("Review command is unavailable in the requested scope");
      return this.getCommand(scope, input.commandId);
    });
  }

  /** A true result commits the only dispatch reservation for this intent. */
  claimDispatch(scope: ReviewExecutionScope, input: CommandIntent): boolean {
    const { intentHash } = hashIntent(scope, input);
    return withReviewLedgerWrite(this.db, () => {
      const command = this.requireIntent(scope, { commandId: input.commandId, intentHash });
      if (command.dispatchClaimedAt !== null || command.settledAt !== null) return false;
      this.requireRunning(this.requireScope(scope));
      this.requireRunningAttempt(scope, command.attemptId);
      this.appendDispatchEvent(input.commandId, "dispatch_claimed");
      return true;
    });
  }

  observeDispatch(scope: ReviewExecutionScope, ref: CommandReference): ReviewCommand {
    return withReviewLedgerWrite(this.db, () => {
      const command = this.requireIntent(scope, ref);
      if (command.dispatchedAt !== null) return command;
      if (command.dispatchClaimedAt === null || command.settledAt !== null) {
        throw new Error("Review command has no outstanding dispatch reservation");
      }
      this.appendDispatchEvent(ref.commandId, "dispatched");
      return this.getCommand(scope, ref.commandId);
    });
  }

  settleCommand(
    scope: ReviewExecutionScope,
    ref: CommandReference,
    outcome: CommandSettlement,
  ): ReviewCommand {
    validateSettlement(outcome);
    const { state, exitCode = null, reasonCode = null } = outcome;
    return withReviewLedgerWrite(this.db, () => {
      const command = this.requireIntent(scope, ref);
      if (command.settledAt !== null) {
        if (
          command.resultState !== state ||
          command.exitCode !== exitCode ||
          command.reasonCode !== reasonCode
        ) {
          throw new Error("Review command already settled with another outcome");
        }
        return command;
      }
      if (
        (state === "observed_success" || state === "observed_failed") &&
        command.dispatchedAt === null
      ) {
        throw new Error("Review command dispatch must be observed before recording its result");
      }
      this.db
        .prepare(`
        insert into review_command_events (command_id, phase, created_at, result_state, exit_code, reason_code)
        values (?, 'settled', ?, ?, ?, ?)
      `)
        .run(ref.commandId, new Date().toISOString(), state, exitCode, reasonCode);
      return this.getCommand(scope, ref.commandId);
    });
  }

  getCommand(scope: ReviewExecutionScope, commandId: string): ReviewCommand {
    const command = this.findCommand(scope, commandId);
    if (!command) throw new Error("Review command is unavailable in the requested scope");
    return command;
  }

  listAttempts(scope: ReviewExecutionScope, options: PageOptions = {}) {
    const page = this.page<ReviewAttempt>(
      scope,
      options,
      "review_attempts",
      selectAttempts,
      "a.sequence",
    );
    return { attempts: page.rows, nextCursor: page.nextCursor };
  }

  listCommands(scope: ReviewExecutionScope, options: PageOptions = {}) {
    const page = this.page<CommandRow>(
      scope,
      options,
      "review_commands",
      selectCommands,
      "c.sequence",
    );
    return { commands: page.rows.map(toCommand), nextCursor: page.nextCursor };
  }

  private requireScope(scope: ReviewExecutionScope): ReviewRun {
    const run = this.lifecycle.getRun(scope);
    if (
      run.sourceSnapshotId === null ||
      run.sourceSnapshotId !== scope.sourceSnapshotId ||
      run.childSessionId === null ||
      run.childSessionId !== scope.sessionScope
    ) {
      throw new Error(
        "Review execution is unavailable in the requested snapshot and session scope",
      );
    }
    return run;
  }

  private requireRunning(run: ReviewRun): void {
    if (run.executionStatus !== "running") throw new Error("Review execution is no longer running");
    const child = this.db
      .prepare(
        "select 1 from agent_sessions where id = ? and parent_session_id = ? and workspace_id = ?",
      )
      .get(run.childSessionId, run.originSessionId, run.workspaceId);
    if (!child) throw new Error("Review child session is no longer available");
  }

  private requireRunningAttempt(scope: ReviewExecutionScope, attemptId: string): void {
    if (this.getAttempt(scope, attemptId).state !== "running")
      throw new Error("Review attempt is no longer running");
  }

  private requireIntent(scope: ReviewExecutionScope, ref: CommandReference): ReviewCommand {
    const command = this.getCommand(scope, ref.commandId);
    if (command.intentHash !== ref.intentHash)
      throw new Error("Review command intent identity does not match");
    return command;
  }

  private findAttempt(scope: ReviewExecutionScope, attemptId: string): ReviewAttempt | undefined {
    return this.db
      .prepare(`${selectAttempts} and a.id = ?`)
      .get(...scopeParams(scope), attemptId) as ReviewAttempt | undefined;
  }

  private findCommand(scope: ReviewExecutionScope, commandId: string): ReviewCommand | undefined {
    const row = this.db
      .prepare(`${selectCommands} and c.id = ?`)
      .get(...scopeParams(scope), commandId) as CommandRow | undefined;
    return row ? toCommand(row) : undefined;
  }

  private appendDispatchEvent(commandId: string, phase: "dispatch_claimed" | "dispatched"): void {
    this.db
      .prepare("insert into review_command_events (command_id, phase, created_at) values (?, ?, ?)")
      .run(commandId, phase, new Date().toISOString());
  }

  private hasUnsettledCommands(attempt: ReviewAttempt): boolean {
    return (
      this.db
        .prepare(`
      select 1 from review_commands c where c.review_id = ? and c.attempt_id = ?
        and not exists (select 1 from review_command_events e where e.command_id = c.id and e.phase = 'settled')
      limit 1
    `)
        .get(attempt.runId, attempt.attemptId) !== undefined
    );
  }

  private page<Row extends { sequence: number }>(
    scope: ReviewExecutionScope,
    { limit = 100, cursor }: PageOptions,
    table: PageTable,
    query: string,
    sequenceColumn: "a.sequence" | "c.sequence",
  ): { rows: Row[]; nextCursor: ExecutionCursor | null } {
    this.requireScope(scope);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      throw new Error("Invalid review ledger page size");
    if (
      cursor &&
      (cursor.runId !== scope.runId ||
        cursor.sourceSnapshotId !== scope.sourceSnapshotId ||
        cursor.sessionScope !== scope.sessionScope ||
        cursor.table !== table ||
        !Number.isSafeInteger(cursor.after) ||
        !Number.isSafeInteger(cursor.through) ||
        cursor.after < 1 ||
        cursor.after >= cursor.through)
    ) {
      throw new Error("Invalid review execution cursor");
    }

    const latest = this.db
      .prepare(`
      select coalesce(max(sequence), 0) as sequence from ${table}
      where review_id = (select r.id from review_runs r where ${executionScope})
    `)
      .get(...scopeParams(scope)) as { sequence: number };
    const through = cursor?.through ?? latest.sequence;
    if (through > latest.sequence) throw new Error("Invalid review execution cursor");
    const rows = this.db
      .prepare(`${query} and ${sequenceColumn} > ? and ${sequenceColumn} <= ?
      order by ${sequenceColumn} limit ?`)
      .all(...scopeParams(scope), cursor?.after ?? 0, through, limit) as Row[];
    const last = rows.at(-1);
    const nextCursor =
      last && last.sequence < through
        ? {
            runId: scope.runId,
            sourceSnapshotId: scope.sourceSnapshotId,
            sessionScope: scope.sessionScope,
            table,
            after: last.sequence,
            through,
          }
        : null;
    return { rows, nextCursor };
  }
}
