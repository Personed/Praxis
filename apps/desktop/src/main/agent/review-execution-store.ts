import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type ReviewArtifactFailureReason,
  type ReviewArtifactImportFailure,
  reviewArtifactFailureStates,
} from "../../shared/review-delivery";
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

const testStatuses = [
  "planned",
  "discovered",
  "skipped",
  "ignored",
  "blocked",
  "interrupted",
  "infrastructure_failed",
  "failed",
  "passed",
  "incomplete",
] as const;

type TestObservation = {
  phase: "before" | "after";
  origin: string;
  framework: string;
  status: (typeof testStatuses)[number];
  testedSnapshotId: string;
  scenarioId: string | null;
  criterionIds: readonly string[];
  artifactIds: readonly string[];
  durationMs: number | null;
  assertionSummary: string | null;
  startedAt: string | null;
  endedAt: string | null;
};

type TestInput = Omit<TestObservation, "testedSnapshotId" | "scenarioId"> & {
  testId: string;
  attemptId: string;
  commandId: string;
  testedSnapshotId?: string;
  scenarioId?: string | null;
};

export type ReviewTest = TestObservation &
  Pick<TestInput, "testId" | "attemptId" | "commandId"> & {
    schemaVersion: 1;
    runId: string;
    sourceSnapshotId: string;
    sequence: number;
    recordedAt: string;
  };

export type ReviewArtifactImport = {
  artifactId: string;
  attemptId: string;
  kind: string;
  mediaType: string;
  sizeBytes: number;
  sha256: string;
  completeness: "complete" | "partial";
  scenarioId?: string | null;
  capturePolicyId?: string | null;
};

type ArtifactInput = ReviewArtifactImport & { storageKey: string };

export type ReviewArtifactReference = Omit<ArtifactInput, "scenarioId" | "capturePolicyId"> & {
  schemaVersion: 1;
  runId: string;
  sourceSnapshotId: string;
  sessionScope: string;
  scenarioId: string | null;
  capturePolicyId: string | null;
  sequence: number;
  importedAt: string;
};

type CommandRow = Omit<ReviewCommand, "automaticReplayAllowed">;
type TestRow = Omit<ReviewTest, keyof TestObservation> & { observationJson: string };
type PageTable = "review_attempts" | "review_commands" | "review_artifacts" | "review_tests";
type ExecutionCursor = Pick<ReviewExecutionScope, "runId" | "sourceSnapshotId" | "sessionScope"> & {
  table: PageTable;
  after: number;
  through: number;
};
type PageOptions = { limit?: number; cursor?: ExecutionCursor };

const executionScope = `r.id = ? and r.origin_session_id = ? and r.origin_agent_run_id is ?
  and r.source_snapshot_id = ? and r.child_session_id = ?`;

function scopeParams(scope: ReviewExecutionScope): Array<string | null> {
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

const selectArtifacts = `
  select 1 as schemaVersion, r.id as runId, r.source_snapshot_id as sourceSnapshotId,
    r.child_session_id as sessionScope,
    a.id as artifactId, a.attempt_id as attemptId, a.sequence,
    a.kind, a.media_type as mediaType, a.size_bytes as sizeBytes, a.sha256,
    a.completeness, a.scenario_id as scenarioId, a.capture_policy_id as capturePolicyId,
    a.storage_key as storageKey, a.imported_at as importedAt
  from review_artifacts a join review_runs r on r.id = a.review_id
  where ${executionScope}`;

const selectTests = `
  select 1 as schemaVersion, r.id as runId, r.source_snapshot_id as sourceSnapshotId,
    t.id as testId, t.attempt_id as attemptId, t.command_id as commandId, t.sequence,
    t.observation_json as observationJson, t.recorded_at as recordedAt
  from review_tests t join review_runs r on r.id = t.review_id
  where ${executionScope}`;

function toCommand(row: CommandRow): ReviewCommand {
  return { ...row, automaticReplayAllowed: false };
}

function toTest({ observationJson, ...row }: TestRow): ReviewTest {
  const observation = JSON.parse(observationJson) as TestObservation;
  return {
    ...row,
    ...observation,
    testedSnapshotId: observation.testedSnapshotId ?? row.sourceSnapshotId,
    scenarioId: observation.scenarioId ?? null,
  };
}

function encodeTestObservation(scope: ReviewExecutionScope, input: TestInput): string {
  const {
    phase,
    origin,
    framework,
    status,
    criterionIds,
    artifactIds,
    durationMs,
    assertionSummary,
    startedAt,
    endedAt,
  } = input;
  for (const id of [input.testId, input.attemptId, input.commandId, origin, framework]) {
    requireReviewLedgerIdentity(id);
  }
  const testedSnapshotId = input.testedSnapshotId ?? scope.sourceSnapshotId;
  const scenarioId = input.scenarioId ?? null;
  requireReviewLedgerIdentity(testedSnapshotId);
  if (scenarioId !== null) requireReviewLedgerIdentity(scenarioId);
  if (!testStatuses.includes(status) || (phase !== "before" && phase !== "after")) {
    throw new Error("Invalid review test observation");
  }
  if (!Array.isArray(criterionIds) || !Array.isArray(artifactIds)) {
    throw new Error("Review test requires lists of criteria and artifacts");
  }
  for (const id of [...criterionIds, ...artifactIds]) requireReviewLedgerIdentity(id);
  if (
    (durationMs !== null && (!Number.isFinite(durationMs) || durationMs < 0)) ||
    (assertionSummary !== null && typeof assertionSummary !== "string")
  ) {
    throw new Error("Invalid review test result details");
  }
  for (const time of [startedAt, endedAt]) {
    if (time !== null && (typeof time !== "string" || !Number.isFinite(Date.parse(time)))) {
      throw new Error("Invalid review test timestamp");
    }
  }
  if (startedAt !== null && endedAt !== null && Date.parse(startedAt) > Date.parse(endedAt)) {
    throw new Error("Review test ended before it started");
  }
  const observation: TestObservation = {
    phase,
    origin,
    framework,
    status,
    testedSnapshotId,
    scenarioId,
    criterionIds,
    artifactIds,
    durationMs,
    assertionSummary,
    startedAt,
    endedAt,
  };
  return JSON.stringify(observation);
}

function validateArtifact(input: ArtifactInput): void {
  for (const value of [
    input.artifactId,
    input.attemptId,
    input.kind,
    input.mediaType,
    input.storageKey,
  ]) {
    requireReviewLedgerIdentity(value);
  }
  for (const value of [input.scenarioId, input.capturePolicyId]) {
    if (value !== undefined && value !== null) requireReviewLedgerIdentity(value);
  }
  if (
    !Number.isSafeInteger(input.sizeBytes) ||
    input.sizeBytes < 0 ||
    typeof input.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(input.sha256) ||
    /^0{64}$/.test(input.sha256) ||
    (input.completeness !== "complete" && input.completeness !== "partial")
  ) {
    throw new Error("Invalid measured review artifact metadata");
  }
  if (
    /[\\:]/.test(input.storageKey) ||
    input.storageKey.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error("Invalid review artifact storage key");
  }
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
      const run = this.getRun(scope);
      const retryOfAttemptId = input.retryOfAttemptId ?? null;
      const previous = this.findAttempt(scope, input.attemptId);
      if (previous) {
        if (previous.retryOfAttemptId !== retryOfAttemptId)
          throw new Error("Conflicting review attempt ID");
        if (previous.state !== "running") throw new Error("Review attempt is already settled");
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
      const run = this.getRun(scope);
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

  /** The dispatcher observes start only once the assigned review environment accepts the command. */
  async dispatchCommand(
    scope: ReviewExecutionScope,
    input: CommandIntent,
    dispatch: (observeStart: () => void) => Promise<CommandSettlement>,
  ): Promise<ReviewCommand> {
    const intent = this.recordIntent(scope, input);
    if (!this.claimDispatch(scope, input)) return this.getCommand(scope, input.commandId);
    const outcome = await dispatch(() => {
      this.observeDispatch(scope, intent);
    });
    return this.settleCommand(scope, intent, outcome);
  }

  /** A true result commits the only dispatch reservation for this intent. */
  claimDispatch(scope: ReviewExecutionScope, input: CommandIntent): boolean {
    const { intentHash } = hashIntent(scope, input);
    return withReviewLedgerWrite(this.db, () => {
      const command = this.requireIntent(scope, { commandId: input.commandId, intentHash });
      if (command.dispatchClaimedAt !== null || command.settledAt !== null) return false;
      this.requireRunning(this.getRun(scope));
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

  /** The artifact importer supplies metadata measured after storing the bytes. */
  recordArtifactReference(
    scope: ReviewExecutionScope,
    input: ArtifactInput,
  ): ReviewArtifactReference {
    validateArtifact(input);
    const scenarioId = input.scenarioId ?? null;
    const capturePolicyId = input.capturePolicyId ?? null;
    return withReviewLedgerWrite(this.db, () => {
      this.getRun(scope);
      const previous = this.findArtifact(scope, input.artifactId);
      if (previous) {
        if (
          previous.attemptId !== input.attemptId ||
          previous.kind !== input.kind ||
          previous.mediaType !== input.mediaType ||
          previous.sizeBytes !== input.sizeBytes ||
          previous.sha256 !== input.sha256 ||
          previous.completeness !== input.completeness ||
          previous.scenarioId !== scenarioId ||
          previous.capturePolicyId !== capturePolicyId ||
          previous.storageKey !== input.storageKey
        ) {
          throw new Error("Conflicting review artifact ID");
        }
        return previous;
      }

      this.getAttempt(scope, input.attemptId);
      const inserted = this.db
        .prepare(`
        insert into review_artifacts (id, review_id, attempt_id, sequence, kind, media_type,
          size_bytes, sha256, completeness, scenario_id, capture_policy_id, storage_key, imported_at)
        values (?, ?, ?, (select coalesce(max(sequence), 0) + 1 from review_artifacts where review_id = ?),
          ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict(id) do nothing
      `)
        .run(
          input.artifactId,
          scope.runId,
          input.attemptId,
          scope.runId,
          input.kind,
          input.mediaType,
          input.sizeBytes,
          input.sha256,
          input.completeness,
          scenarioId,
          capturePolicyId,
          input.storageKey,
          new Date().toISOString(),
        );
      if (inserted.changes !== 1)
        throw new Error("Review artifact is unavailable in the requested scope");
      this.db
        .prepare(`delete from review_artifact_import_failures
        where review_id = ? and attempt_id = ? and artifact_id = ?`)
        .run(scope.runId, input.attemptId, input.artifactId);
      return this.getArtifactReference(scope, input.artifactId);
    });
  }

  getArtifactReference(scope: ReviewExecutionScope, artifactId: string): ReviewArtifactReference {
    const artifact = this.findArtifact(scope, artifactId);
    if (!artifact) throw new Error("Review artifact is unavailable in the requested scope");
    return artifact;
  }

  recordArtifactImportFailure(
    scope: ReviewExecutionScope,
    input: Pick<ArtifactInput, "artifactId" | "attemptId">,
    reasonCode: ReviewArtifactFailureReason,
  ): void {
    requireReviewLedgerIdentity(input.artifactId);
    withReviewLedgerWrite(this.db, () => {
      this.getAttempt(scope, input.attemptId);
      this.db
        .prepare(`insert into review_artifact_import_failures
          (review_id, attempt_id, artifact_id, reason_code, recorded_at)
        select ?, ?, ?, ?, ? where not exists (select 1 from review_artifacts where id = ?)
        on conflict(review_id, attempt_id, artifact_id) do update
          set reason_code = excluded.reason_code, recorded_at = excluded.recorded_at`)
        .run(
          scope.runId,
          input.attemptId,
          input.artifactId,
          reasonCode,
          new Date().toISOString(),
          input.artifactId,
        );
    });
  }

  listArtifactImportFailures(scope: ReviewExecutionScope): ReviewArtifactImportFailure[] {
    this.getRun(scope);
    const rows = this.db
      .prepare(`select artifact_id as artifactId, attempt_id as attemptId,
        reason_code as reasonCode from review_artifact_import_failures
        where review_id = ? order by recorded_at, attempt_id, artifact_id`)
      .all(scope.runId) as Array<Omit<ReviewArtifactImportFailure, "completeness">>;
    return rows.map((row) => ({
      ...row,
      completeness: reviewArtifactFailureStates[row.reasonCode],
    }));
  }

  /** A fact ID addresses one observation, including a planned test or the result of a retry. */
  recordTest(scope: ReviewExecutionScope, input: TestInput): ReviewTest {
    const observationJson = encodeTestObservation(scope, input);
    return withReviewLedgerWrite(this.db, () => {
      this.getRun(scope);
      const previous = this.findTest(scope, input.testId);
      if (previous) {
        const stored = toTest(previous);
        if (
          previous.attemptId !== input.attemptId ||
          previous.commandId !== input.commandId ||
          encodeTestObservation(scope, stored) !== observationJson
        ) {
          throw new Error("Conflicting review test observation ID");
        }
        return stored;
      }

      const command = this.getCommand(scope, input.commandId);
      if (command.attemptId !== input.attemptId)
        throw new Error("Review test command belongs to another attempt");
      if (
        (input.status === "passed" || input.status === "failed") &&
        command.dispatchedAt === null
      ) {
        throw new Error("Review test result requires observed command dispatch");
      }
      for (const artifactId of input.artifactIds) {
        if (this.getArtifactReference(scope, artifactId).attemptId !== input.attemptId) {
          throw new Error("Review test artifact belongs to another attempt");
        }
      }

      const inserted = this.db
        .prepare(`
        insert into review_tests (id, review_id, attempt_id, command_id, sequence, observation_json, recorded_at)
        values (?, ?, ?, ?, (select coalesce(max(sequence), 0) + 1 from review_tests where review_id = ?), ?, ?)
        on conflict(id) do nothing
      `)
        .run(
          input.testId,
          scope.runId,
          input.attemptId,
          input.commandId,
          scope.runId,
          observationJson,
          new Date().toISOString(),
        );
      if (inserted.changes !== 1)
        throw new Error("Review test is unavailable in the requested scope");
      return this.getTest(scope, input.testId);
    });
  }

  getTest(scope: ReviewExecutionScope, testId: string): ReviewTest {
    const row = this.findTest(scope, testId);
    if (!row) throw new Error("Review test is unavailable in the requested scope");
    return toTest(row);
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

  listArtifactReferences(scope: ReviewExecutionScope, options: PageOptions = {}) {
    const page = this.page<ReviewArtifactReference>(
      scope,
      options,
      "review_artifacts",
      selectArtifacts,
      "a.sequence",
    );
    return { artifacts: page.rows, nextCursor: page.nextCursor };
  }

  listTests(scope: ReviewExecutionScope, options: PageOptions = {}) {
    const page = this.page<TestRow>(scope, options, "review_tests", selectTests, "t.sequence");
    return { tests: page.rows.map(toTest), nextCursor: page.nextCursor };
  }

  getRun(scope: ReviewExecutionScope): ReviewRun {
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

  private findArtifact(
    scope: ReviewExecutionScope,
    artifactId: string,
  ): ReviewArtifactReference | undefined {
    return this.db
      .prepare(`${selectArtifacts} and a.id = ?`)
      .get(...scopeParams(scope), artifactId) as ReviewArtifactReference | undefined;
  }

  private findTest(scope: ReviewExecutionScope, testId: string): TestRow | undefined {
    return this.db.prepare(`${selectTests} and t.id = ?`).get(...scopeParams(scope), testId) as
      | TestRow
      | undefined;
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
    sequenceColumn: "a.sequence" | "c.sequence" | "t.sequence",
  ): { rows: Row[]; nextCursor: ExecutionCursor | null } {
    this.getRun(scope);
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
