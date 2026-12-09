import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateDatabase } from "../db/database";
import { ReviewAssessmentStore } from "./review-assessment-store";
import { type ReviewExecutionScope, ReviewExecutionStore } from "./review-execution-store";
import { ReviewFindingStore } from "./review-finding-store";
import { ReviewLedgerStore, type ReviewLifecycleChange } from "./review-ledger-store";
import { ReviewPatchStore } from "./review-patch-store";

vi.mock("electron", () => ({ app: {} }));

const origin = {
  originSessionId: "parent",
  originAgentRunId: "parent-run",
  originKind: "agent_tool_invocation" as const,
  originMessageId: "origin-message",
  originRequestEventCursor: null,
  workspaceId: "workspace",
  mode: "review",
  modelSelection: {
    providerId: "provider",
    modelId: "model",
    effortId: "high",
    source: "origin-session-user-selection" as const,
  },
  environmentProfileId: "kiri-profile",
  policySnapshotId: "policy",
};

const scope: ReviewExecutionScope = {
  runId: "review-one",
  originSessionId: origin.originSessionId,
  originAgentRunId: origin.originAgentRunId,
  sourceSnapshotId: "source-one",
  sessionScope: "child-one",
};

const secondScope: ReviewExecutionScope = {
  ...scope,
  runId: "review-two",
  sourceSnapshotId: "source-two",
  sessionScope: "child-two",
};

const command = {
  commandId: "command-one",
  attemptId: "attempt-one",
  tool: "review.exec",
  cwd: "/snapshot",
  argumentsBytes: Buffer.from('["fixture-check", "private-argument"]'),
};

const plannedTest = {
  testId: "test-planned",
  attemptId: command.attemptId,
  commandId: command.commandId,
  phase: "before",
  origin: "existing_suite",
  framework: "vitest",
  status: "planned",
  criterionIds: ["AC-13"],
  artifactIds: [],
  durationMs: null,
  assertionSummary: null,
  startedAt: null,
  endedAt: null,
} as const;

const trace = Buffer.from("partial trace bytes");
const artifactInput = {
  artifactId: "trace-one",
  attemptId: command.attemptId,
  kind: "trace",
  mediaType: "application/zip",
  sizeBytes: trace.length,
  sha256: createHash("sha256").update(trace).digest("hex"),
  completeness: "partial",
  storageKey: "reviews/review-one/trace-one.zip",
} as const;

const findingInput = {
  findingId: "settings-persistence",
  title: "Settings are discarded after reload",
  locations: [{ path: "src/settings.ts", startLine: 12, endLine: 17 }],
  expectedBehavior: "Saved settings are restored",
  observedBehavior: "Reload shows the defaults",
  condition: "Saving a setting, then reloading",
  impact: "The user loses the saved selection",
  severity: "high",
  confidence: "confirmed",
  reproductionTestIds: ["reproduction"],
  evidenceArtifactIds: [],
} as const;

let dir: string;
let path: string;
let db: DatabaseSync;
let ledger: ReviewLedgerStore;
let execution: ReviewExecutionStore;

function open(): void {
  db = new DatabaseSync(path);
  db.exec("pragma journal_mode = WAL");
  migrateDatabase(db);
  ledger = new ReviewLedgerStore(db);
  execution = new ReviewExecutionStore(db);
}

function transition(inScope: ReviewExecutionScope, change: ReviewLifecycleChange): void {
  const afterSequence = ledger.getRun(inScope).lifecycleSequence;
  ledger.transition(inScope, { id: `lifecycle-${afterSequence}`, afterSequence, change });
}

function startReview(inScope: ReviewExecutionScope): void {
  ledger.admit({ ...origin, ...inScope });
  transition(inScope, { type: "admitted" });
  transition(inScope, {
    type: "snapshot_persisted",
    sourceSnapshotId: inScope.sourceSnapshotId,
    contextSnapshotId: `context-${inScope.runId}`,
  });
  transition(inScope, { type: "environment_ready", childSessionId: inScope.sessionScope });
}

function startObservedTestCommand(inScope: ReviewExecutionScope, input: typeof command): void {
  const intent = execution.recordIntent(inScope, input);
  expect(execution.claimDispatch(inScope, input)).toBe(true);
  execution.observeDispatch(inScope, intent);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "praxis-review-execution-"));
  path = join(dir, "desktop.sqlite");
  open();
  db.exec(`
    insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', '/workspace', 'Workspace', 'now', 'now');
    insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('parent', 'workspace', 'Parent', '/workspace', 'idle', null, 'now', 'now'),
           ('child-one', 'workspace', 'Child one', '/workspace', 'idle', 'parent', 'now', 'now'),
           ('child-two', 'workspace', 'Child two', '/workspace', 'idle', 'parent', 'now', 'now');
    insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at)
    values ('parent-run', 'parent', 'origin-message', 'prompt', 'running', 'now');
  `);
  startReview(scope);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("review execution journal", () => {
  it("preserves unknown capture policy and scenario on existing artifact references", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    execution.recordArtifactReference(scope, artifactInput);
    db.exec("alter table review_artifacts drop column scenario_id");
    db.exec("alter table review_artifacts drop column capture_policy_id");
    db.close();
    open();
    const artifact = execution.getArtifactReference(scope, artifactInput.artifactId);
    expect(artifact).toMatchObject({
      sessionScope: scope.sessionScope,
      scenarioId: null,
      capturePolicyId: null,
      sha256: artifactInput.sha256,
    });
    expect(execution.recordArtifactReference(scope, artifactInput)).toEqual(artifact);
    expect(() =>
      execution.recordArtifactReference(scope, {
        ...artifactInput,
        capturePolicyId: "unrecorded-policy",
      }),
    ).toThrow(/conflicting/i);
  });

  it("adds execution tables while preserving reviews from the lifecycle-only schema", () => {
    const before = ledger.getRun(scope);
    db.exec(`
      drop table review_tests;
      drop table review_artifacts;
      drop table review_command_events;
      drop table review_commands;
      drop table review_attempt_settlements;
      drop table review_attempts;
    `);
    db.close();
    open();

    expect(ledger.getRun(scope)).toEqual(before);
    expect(ledger.listLifecycle(scope).events).toHaveLength(4);
    const attempt = execution.startAttempt(scope, { attemptId: command.attemptId });
    expect(attempt.state).toBe("running");
    expect(execution.recordIntent(scope, command).attemptId).toBe(attempt.attemptId);
    expect(execution.recordTest(scope, plannedTest).status).toBe("planned");
  });

  it("migrates command journals without changing recorded execution or agent history", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    const intent = execution.recordIntent(scope, command);
    expect(execution.claimDispatch(scope, command)).toBe(true);
    const dispatched = execution.observeDispatch(scope, intent);
    db.exec(`
      drop table review_tests;
      drop table review_artifacts;
      drop index idx_review_commands_scope_id;
    `);
    db.close();
    open();

    expect(execution.getCommand(scope, command.commandId)).toEqual(dispatched);
    expect(execution.listTests(scope)).toEqual({ tests: [], nextCursor: null });
    expect(execution.recordTest(scope, plannedTest).commandId).toBe(command.commandId);
    expect(
      db.prepare("select status from agent_runs where id = ?").get(origin.originAgentRunId),
    ).toMatchObject({ status: "running" });
    expect(db.prepare("pragma foreign_key_check").all()).toEqual([]);
  });

  it("retains test observations and partial evidence across reopen and retry", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    const intent = execution.recordIntent(scope, command);
    const planned = execution.recordTest(scope, plannedTest);
    const skipped = execution.recordTest(scope, {
      ...plannedTest,
      testId: "test-skipped",
      status: "skipped",
    });
    expect(execution.recordTest(scope, plannedTest)).toEqual(planned);
    expect(execution.listTests(scope).tests.map(({ status }) => status)).toEqual([
      "planned",
      "skipped",
    ]);
    expect(execution.getCommand(scope, command.commandId).resultState).toBe("pending");
    expect(() =>
      execution.recordTest(scope, { ...plannedTest, testId: "test-unobserved", status: "passed" }),
    ).toThrow(/requires observed/);
    expect(() => execution.recordTest(scope, { ...plannedTest, status: "skipped" })).toThrow(
      /conflicting/i,
    );

    expect(execution.claimDispatch(scope, command)).toBe(true);
    execution.observeDispatch(scope, intent);
    execution.settleCommand(scope, intent, { state: "observed_failed", exitCode: 1 });
    const artifact = execution.recordArtifactReference(scope, artifactInput);
    expect(execution.recordArtifactReference(scope, artifactInput)).toEqual(artifact);
    const failed = execution.recordTest(scope, {
      ...plannedTest,
      testId: "test-first-failure",
      status: "failed",
      artifactIds: [artifact.artifactId],
      durationMs: 14,
      assertionSummary: "fixture value did not persist",
    });
    execution.finishAttempt(scope, command.attemptId, "failed");
    const firstPage = execution.listTests(scope, { limit: 1 });
    expect(firstPage.tests).toEqual([planned]);
    const cursor = firstPage.nextCursor;
    if (!cursor) throw new Error("Expected more observations in the first page");

    db.close();
    open();
    const retry = { ...command, attemptId: "attempt-retry", commandId: "command-retry" };
    execution.startAttempt(scope, {
      attemptId: retry.attemptId,
      retryOfAttemptId: command.attemptId,
    });
    const retryIntent = execution.recordIntent(scope, retry);
    expect(execution.claimDispatch(scope, retry)).toBe(true);
    execution.observeDispatch(scope, retryIntent);
    execution.settleCommand(scope, retryIntent, { state: "observed_success", exitCode: 0 });
    const passed = execution.recordTest(scope, {
      ...plannedTest,
      testId: "test-retry-pass",
      attemptId: retry.attemptId,
      commandId: retry.commandId,
      phase: "after",
      status: "passed",
    });
    execution.finishAttempt(scope, retry.attemptId, "completed");

    expect(execution.getTest(scope, failed.testId)).toEqual(failed);
    expect(execution.getArtifactReference(scope, artifact.artifactId)).toEqual(artifact);
    expect(execution.listArtifactReferences(scope).artifacts).toEqual([artifact]);
    expect(execution.listTests(scope, { cursor })).toEqual({
      tests: [skipped, failed],
      nextCursor: null,
    });
    expect(execution.listTests(scope).tests).toEqual([planned, skipped, failed, passed]);
    expect(db.prepare("pragma foreign_key_check").all()).toEqual([]);
  });

  it("rejects cross-scope and cross-attempt test and artifact references", () => {
    startReview(secondScope);
    execution.startAttempt(scope, { attemptId: command.attemptId });
    execution.recordIntent(scope, command);
    execution.recordTest(scope, plannedTest);
    expect(() =>
      execution.recordArtifactReference(scope, { ...artifactInput, sha256: "0".repeat(64) }),
    ).toThrow(/measured/);
    expect(() =>
      execution.recordArtifactReference(scope, {
        ...artifactInput,
        storageKey: "reviews/../external",
      }),
    ).toThrow(/storage key/);
    const artifact = execution.recordArtifactReference(scope, artifactInput);
    expect(() =>
      execution.recordArtifactReference(scope, { ...artifactInput, completeness: "complete" }),
    ).toThrow(/conflicting/i);
    expect(() => execution.getArtifactReference(secondScope, artifact.artifactId)).toThrow(/scope/);
    expect(() => execution.getTest(secondScope, plannedTest.testId)).toThrow(/scope/);

    const secondAttempt = execution.startAttempt(secondScope, {
      attemptId: "second-review-attempt",
    });
    const secondCommand = execution.recordIntent(secondScope, {
      ...command,
      commandId: "second-review-command",
      attemptId: secondAttempt.attemptId,
    });
    expect(() =>
      execution.recordArtifactReference(secondScope, {
        ...artifactInput,
        attemptId: secondAttempt.attemptId,
      }),
    ).toThrow(/scope/);
    const blockedTest = {
      ...plannedTest,
      testId: "other-blocked",
      status: "blocked",
      attemptId: secondAttempt.attemptId,
      commandId: secondCommand.commandId,
    } as const;
    expect(() =>
      execution.recordTest(secondScope, { ...blockedTest, artifactIds: [artifact.artifactId] }),
    ).toThrow(/scope/);
    expect(() =>
      execution.recordTest(secondScope, { ...blockedTest, commandId: command.commandId }),
    ).toThrow(/scope/);
    expect(() =>
      execution.recordTest(secondScope, { ...blockedTest, testId: plannedTest.testId }),
    ).toThrow(/scope/);
    expect(execution.listTests(secondScope).tests).toEqual([]);

    execution.finishAttempt(scope, command.attemptId, "interrupted");
    const newAttempt = execution.startAttempt(scope, {
      attemptId: "new-attempt",
      retryOfAttemptId: command.attemptId,
    });
    const newCommand = execution.recordIntent(scope, {
      ...command,
      commandId: "new-command",
      attemptId: newAttempt.attemptId,
    });
    expect(() =>
      execution.recordTest(scope, { ...blockedTest, commandId: newCommand.commandId }),
    ).toThrow(/another attempt/);
    expect(() =>
      execution.recordTest(scope, {
        ...blockedTest,
        commandId: newCommand.commandId,
        attemptId: newAttempt.attemptId,
        artifactIds: [artifact.artifactId],
      }),
    ).toThrow(/another attempt/);
    expect(
      execution.recordTest(scope, {
        ...blockedTest,
        commandId: newCommand.commandId,
        attemptId: newAttempt.attemptId,
        status: "infrastructure_failed",
      }).status,
    ).toBe("infrastructure_failed");
  });

  it("pages the complete journal beyond 500 tests and 20 artifact references", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    execution.recordIntent(scope, command);
    const artifactCount = 21;
    for (let index = 0; index < artifactCount; index++) {
      execution.recordArtifactReference(scope, {
        ...artifactInput,
        artifactId: `artifact-${index}`,
        storageKey: `review/artifact-${index}`,
      });
    }
    const testCount = 501;
    for (let index = 0; index < testCount; index++) {
      execution.recordTest(scope, {
        ...plannedTest,
        testId: `test-${index}`,
        status: "ignored",
        artifactIds: [`artifact-${index % artifactCount}`],
      });
    }
    const projection = new ReviewAssessmentStore(db).getProjection(scope);
    expect(projection.tests).toHaveLength(20);
    expect(projection.artifacts).toHaveLength(20);
    expect(projection.projectionTruncated).toBe(true);
    const artifactPage = execution.listArtifactReferences(scope, { limit: 20 });
    const artifactCursor = artifactPage.nextCursor;
    if (!artifactCursor) throw new Error("Expected another artifact page");
    expect(
      [
        ...artifactPage.artifacts,
        ...execution.listArtifactReferences(scope, { cursor: artifactCursor }).artifacts,
      ].map(({ artifactId }) => artifactId),
    ).toEqual(Array.from({ length: artifactCount }, (_, index) => `artifact-${index}`));

    let page = execution.listTests(scope, { limit: 200 });
    const ids = page.tests.map(({ testId }) => testId);
    while (page.nextCursor) {
      page = execution.listTests(scope, { limit: 200, cursor: page.nextCursor });
      ids.push(...page.tests.map(({ testId }) => testId));
    }
    expect(ids).toEqual(Array.from({ length: testCount }, (_, index) => `test-${index}`));
    expect(ledger.getRun(scope).testVerdict).toBe("not_run");
  });

  it("keeps a hypothesis separate from infrastructure failure and rejects invalid finding links", () => {
    startReview(secondScope);
    execution.startAttempt(scope, { attemptId: command.attemptId });
    execution.recordIntent(scope, command);
    execution.recordTest(scope, {
      ...plannedTest,
      testId: "reproduction",
      status: "infrastructure_failed",
    });
    const findings = new ReviewFindingStore(db);
    expect(() => findings.recordFinding(scope, findingInput)).toThrow(/failed reproduction/);

    const input = { ...findingInput, confidence: "hypothesis" } as const;
    const hypothesis = findings.recordFinding(scope, input);
    expect(hypothesis).toMatchObject({
      confidence: "hypothesis",
      introducedByChange: "unknown",
      sourceSnapshotId: scope.sourceSnapshotId,
    });
    expect(findings.recordFinding(scope, input)).toEqual(hypothesis);
    expect(() =>
      findings.recordFinding(scope, { ...input, impact: "different consequence" }),
    ).toThrow(/conflicting/i);
    expect(() =>
      findings.recordFinding(scope, {
        ...input,
        locations: [{ path: "../workspace/file", startLine: 1, endLine: 2 }],
      }),
    ).toThrow(/location/);
    expect(() =>
      findings.recordFinding(scope, { ...input, evidenceArtifactIds: ["missing-reference"] }),
    ).toThrow(/scope/);
    expect(() => findings.getFinding(secondScope, input.findingId)).toThrow(/scope/);
    expect(findings.listFindings(secondScope).findings).toEqual([]);
    expect(execution.getTest(scope, "reproduction").status).toBe("infrastructure_failed");
  });

  it("attributes a confirmed finding only when a comparable recorded baseline supports it", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    const baselineCommand = { ...command, commandId: "baseline-command" };
    startObservedTestCommand(scope, baselineCommand);
    startObservedTestCommand(scope, command);
    const reproducingTest = {
      ...plannedTest,
      testId: "reproduction",
      phase: "after",
      status: "failed",
      scenarioId: "reload-settings",
      assertionSummary: "defaults",
    } as const;
    execution.recordTest(scope, reproducingTest);
    const baseline = {
      ...plannedTest,
      commandId: baselineCommand.commandId,
      testId: "baseline-pass",
      status: "passed",
      testedSnapshotId: "baseline-source",
      scenarioId: "reload-settings",
    } as const;
    execution.recordTest(scope, baseline);
    execution.recordTest(scope, {
      ...baseline,
      testId: "unrelated-baseline",
      scenarioId: "save-settings",
    });
    execution.recordTest(scope, {
      ...baseline,
      testId: "already-failing",
      status: "failed",
      assertionSummary: "defaults",
    });
    const artifact = execution.recordArtifactReference(scope, artifactInput);
    const findings = new ReviewFindingStore(db);
    const input = { ...findingInput, evidenceArtifactIds: [artifact.artifactId] };
    const confirmed = findings.recordFinding(scope, input);
    expect(confirmed).toMatchObject({ confidence: "confirmed", introducedByChange: "unknown" });

    const regression = findings.recordFinding(scope, {
      ...input,
      findingId: "regression",
      comparison: { currentTestId: "reproduction", baselineTestId: "baseline-pass" },
    });
    expect(regression.introducedByChange).toBe("yes");
    const page = findings.listFindings(scope, { limit: 1 });
    expect(page.findings).toEqual([confirmed]);
    const cursor = page.nextCursor;
    if (!cursor) throw new Error("Expected a next page for the findings");

    expect(
      findings.recordFinding(scope, {
        ...input,
        findingId: "incomparable",
        comparison: { currentTestId: "reproduction", baselineTestId: "unrelated-baseline" },
      }).introducedByChange,
    ).toBe("unknown");
    expect(
      findings.recordFinding(scope, {
        ...input,
        findingId: "preexisting",
        comparison: { currentTestId: "reproduction", baselineTestId: "already-failing" },
      }).introducedByChange,
    ).toBe("no");
    db.close();
    open();
    const reopened = new ReviewFindingStore(db);
    expect(reopened.listFindings(scope, { cursor })).toEqual({
      findings: [regression],
      nextCursor: null,
    });
    expect(reopened.getFinding(scope, regression.findingId)).toEqual(regression);
  });

  it("continues to read and deduplicate observations written before baseline tracking", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    execution.recordIntent(scope, command);
    const observation = execution.recordTest(scope, plannedTest);
    db.prepare(
      `update review_tests set observation_json = json_remove(observation_json, '$.testedSnapshotId', '$.scenarioId') where id = ?`,
    ).run(plannedTest.testId);
    expect(execution.getTest(scope, plannedTest.testId)).toEqual(observation);
    expect(execution.recordTest(scope, plannedTest)).toEqual(observation);
  });

  it("rejects empty or skipped-only passing verdicts and preserves partial evidence", () => {
    const assessments = new ReviewAssessmentStore(db);
    const requested = {
      id: "assessment-1",
      afterSequence: 0,
      assessment: {
        reviewVerdict: "no_defects_confirmed",
        coverageStatus: "partial",
        testVerdict: "passed",
        evidenceStatus: "incomplete",
      },
    } as const;
    expect(() => assessments.recordAssessment(scope, requested)).toThrow(/passing tests/);
    execution.startAttempt(scope, { attemptId: command.attemptId });
    execution.recordIntent(scope, command);
    execution.recordTest(scope, { ...plannedTest, status: "skipped" });
    expect(() => assessments.recordAssessment(scope, requested)).toThrow(/passing tests/);

    startObservedTestCommand(scope, command);
    execution.recordTest(scope, { ...plannedTest, testId: "observed-pass", status: "passed" });
    execution.recordArtifactReference(scope, artifactInput);
    expect(() =>
      assessments.recordAssessment(scope, {
        ...requested,
        assessment: { ...requested.assessment, evidenceStatus: "complete" },
      }),
    ).toThrow(/complete artifact/);
    const recorded = assessments.recordAssessment(scope, requested);
    expect(assessments.recordAssessment(scope, requested)).toEqual(recorded);
    expect(ledger.getRun(scope)).toMatchObject({
      ...requested.assessment,
      executionStatus: "running",
      patchStatus: "not_requested",
    });
    expect(() => assessments.recordAssessment(scope, { ...requested, id: "stale" })).toThrow(
      /stale/i,
    );
    expect(() =>
      assessments.recordAssessment({ ...scope, sessionScope: "wrong" }, requested),
    ).toThrow(/scope/);
    db.close();
    open();
    expect(new ReviewAssessmentStore(db).getLatestAssessment(scope)).toEqual(recorded);
  });

  it("records partially covered confirmed defects independently of execution and rolls back failed writes", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    execution.recordIntent(scope, command);
    execution.recordTest(scope, {
      ...plannedTest,
      testId: "infra",
      status: "infrastructure_failed",
    });
    const assessments = new ReviewAssessmentStore(db);
    const partial = {
      id: "assessment-infrastructure",
      afterSequence: 0,
      assessment: {
        reviewVerdict: "inconclusive",
        coverageStatus: "partial",
        testVerdict: "infrastructure_failed",
        evidenceStatus: "partial",
      },
    } as const;
    expect(() =>
      assessments.recordAssessment(scope, {
        ...partial,
        assessment: { ...partial.assessment, testVerdict: "failed" },
      }),
    ).toThrow(/product test failure/);
    const first = assessments.recordAssessment(scope, partial);
    startObservedTestCommand(scope, command);
    execution.recordTest(scope, { ...plannedTest, testId: "reproduction", status: "failed" });
    new ReviewFindingStore(db).recordFinding(scope, findingInput);
    const later = {
      id: "assessment-finding",
      afterSequence: first.sequence,
      assessment: {
        ...partial.assessment,
        reviewVerdict: "defects_confirmed",
        testVerdict: "failed",
      },
    } as const;
    db.exec(`create trigger reject_assessment before update of review_verdict on review_runs
      begin select raise(abort, 'injected assessment failure'); end`);
    expect(() => assessments.recordAssessment(scope, later)).toThrow(/injected assessment failure/);
    expect(assessments.getLatestAssessment(scope)).toEqual(first);
    db.exec("drop trigger reject_assessment");
    expect(assessments.recordAssessment(scope, later).sequence).toBe(2);
    expect(assessments.recordAssessment(scope, partial)).toEqual(first);
    expect(ledger.getRun(scope)).toMatchObject({ ...later.assessment, executionStatus: "running" });
    expect(
      db.prepare("select status from agent_runs where id = ?").get(scope.originAgentRunId),
    ).toEqual({ status: "running" });
  });

  it("preserves patch provenance and flags integrated bytes that differ from the tested result", () => {
    startReview(secondScope);
    execution.startAttempt(scope, { attemptId: command.attemptId });
    startObservedTestCommand(scope, command);
    execution.recordTest(scope, { ...plannedTest, testId: "reproduction", status: "failed" });
    const finding = new ReviewFindingStore(db).recordFinding(scope, findingInput);
    const patches = new ReviewPatchStore(db);
    const input = {
      patchId: "patch-one",
      findingId: finding.findingId,
      baseSnapshotId: scope.sourceSnapshotId,
      resultSnapshotId: "tested-patch-snapshot",
      preconditionHash: createHash("sha256").update("patch conditions").digest("hex"),
    };
    expect(() => patches.recordProposal(scope, { ...input, baseSnapshotId: "wrong-base" })).toThrow(
      /base/,
    );
    const proposed = patches.recordProposal(scope, input);
    expect(ledger.getRun(scope).patchStatus).toBe("proposed");
    expect(patches.recordProposal(scope, input)).toEqual(proposed);
    expect(() =>
      patches.recordProposal(scope, { ...input, resultSnapshotId: "another-result" }),
    ).toThrow(/conflicting/i);
    expect(() => patches.getPatch(secondScope, input.patchId)).toThrow(/scope/);
    const outcome = { status: "applied", observedSnapshotId: "merged-with-user-edits" } as const;
    expect(() =>
      patches.recordOutcome(scope, { ...input, preconditionHash: "wrong-precondition" }, outcome),
    ).toThrow(/precondition/);
    const applied = patches.recordOutcome(scope, input, outcome);
    expect(applied).toMatchObject({
      status: "applied",
      requiresRevalidation: true,
      resultSnapshotId: input.resultSnapshotId,
      observedSnapshotId: outcome.observedSnapshotId,
    });
    expect(patches.recordOutcome(scope, input, outcome)).toEqual(applied);
    expect(() => patches.recordOutcome(scope, input, { status: "rejected" })).toThrow(
      /another outcome/,
    );
    expect(ledger.getRun(scope)).toMatchObject({ patchStatus: "applied", testVerdict: "not_run" });
    db.close();
    open();
    expect(new ReviewPatchStore(db).listPatches(scope).patches).toEqual([applied]);
  });

  it("persists intent, one dispatch reservation, observed dispatch and settlement separately", () => {
    const attempt = execution.startAttempt(scope, { attemptId: command.attemptId });
    expect(execution.startAttempt(scope, { attemptId: command.attemptId })).toEqual(attempt);
    expect(() => execution.startAttempt(scope, { attemptId: "still-running" })).toThrow(
      /already running/,
    );

    const intent = execution.recordIntent(scope, command);
    expect(intent).toMatchObject({
      resultState: "pending",
      dispatchClaimedAt: null,
      dispatchedAt: null,
      automaticReplayAllowed: false,
      argumentsHash: createHash("sha256").update(command.argumentsBytes).digest("hex"),
    });
    expect(JSON.stringify(db.prepare("select * from review_commands").all())).not.toContain(
      "private-argument",
    );
    expect(execution.recordIntent(scope, command)).toEqual(intent);
    expect(() => execution.finishAttempt(scope, command.attemptId, "completed")).toThrow(
      /unsettled/,
    );
    expect(() => execution.observeDispatch(scope, intent)).toThrow(/reservation/);
    expect(() =>
      execution.settleCommand(scope, intent, { state: "observed_success", exitCode: 0 }),
    ).toThrow(/dispatch must be observed/);

    const independent = new DatabaseSync(path);
    try {
      const otherStore = new ReviewExecutionStore(independent);
      expect(otherStore.getCommand(scope, command.commandId)).toEqual(intent);
      expect(execution.claimDispatch(scope, command)).toBe(true);
      expect(otherStore.claimDispatch(scope, command)).toBe(false);
      expect(otherStore.getCommand(scope, command.commandId)).toMatchObject({
        resultState: "uncertain",
        dispatchClaimedAt: expect.any(String),
        dispatchedAt: null,
      });
    } finally {
      independent.close();
    }

    expect(execution.observeDispatch(scope, intent).dispatchedAt).toEqual(expect.any(String));
    const outcome = { state: "observed_failed", exitCode: 2 } as const;
    const settled = execution.settleCommand(scope, intent, outcome);
    expect(settled).toMatchObject({
      resultState: "observed_failed",
      exitCode: 2,
      settledAt: expect.any(String),
    });
    expect(execution.settleCommand(scope, intent, outcome)).toEqual(settled);
    expect(execution.observeDispatch(scope, intent)).toEqual(settled);
    expect(() => execution.settleCommand(scope, intent, { ...outcome, exitCode: 3 })).toThrow(
      /another outcome/,
    );
    expect(execution.claimDispatch(scope, command)).toBe(false);
    expect(execution.finishAttempt(scope, attempt.attemptId, "failed").state).toBe("failed");
    expect(() => execution.startAttempt(scope, { attemptId: attempt.attemptId })).toThrow(
      /already settled/,
    );
    expect(() => execution.finishAttempt(scope, attempt.attemptId, "completed")).toThrow(
      /another outcome/,
    );
    expect(ledger.getRun(scope).testVerdict).toBe("not_run");
    expect(
      db
        .prepare("select phase from review_command_events order by rowid")
        .all()
        .map((e) => e.phase),
    ).toEqual(["dispatch_claimed", "dispatched", "settled"]);
  });

  it("dispatches through the committed journal and never reruns an uncertain command", async () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    const sideEffect = vi.fn();
    await expect(
      execution.dispatchCommand(scope, command, async (observeStart) => {
        const reader = new DatabaseSync(path);
        try {
          expect(
            new ReviewExecutionStore(reader).getCommand(scope, command.commandId),
          ).toMatchObject({
            resultState: "uncertain",
            dispatchedAt: null,
          });
        } finally {
          reader.close();
        }
        sideEffect();
        observeStart();
        throw new Error("runner disconnected after start");
      }),
    ).rejects.toThrow("runner disconnected after start");

    db.close();
    open();
    const unresolved = await execution.dispatchCommand(scope, command, async () => {
      sideEffect();
      return { state: "observed_success", exitCode: 0 };
    });
    expect(unresolved).toMatchObject({
      resultState: "uncertain",
      dispatchedAt: expect.any(String),
    });
    expect(sideEffect).toHaveBeenCalledTimes(1);

    execution.finishAttempt(scope, command.attemptId, "interrupted");
    const retry = {
      ...command,
      attemptId: "new-attempt-after-crash",
      commandId: "new-command-after-crash",
    };
    execution.startAttempt(scope, {
      attemptId: retry.attemptId,
      retryOfAttemptId: command.attemptId,
    });
    const settled = await execution.dispatchCommand(scope, retry, async (observeStart) => {
      sideEffect();
      observeStart();
      return { state: "observed_success", exitCode: 0 };
    });
    expect(settled.resultState).toBe("observed_success");
    expect(execution.getCommand(scope, command.commandId)).toEqual(unresolved);
    expect(sideEffect).toHaveBeenCalledTimes(2);
  });

  it("rejects changed arguments and identities when recording or claiming a command", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    const intent = execution.recordIntent(scope, command);
    for (const altered of [
      { ...command, cwd: "/other" },
      { ...command, tool: "review.browser" },
      { ...command, attemptId: "different-attempt" },
      { ...command, argumentsBytes: Buffer.from('["other"]') },
    ]) {
      expect(() => execution.recordIntent(scope, altered)).toThrow(/different intent/);
      expect(() => execution.claimDispatch(scope, altered)).toThrow(/identity does not match/);
    }
    expect(() => execution.observeDispatch(scope, { ...intent, intentHash: "wrong" })).toThrow(
      /identity does not match/,
    );
    expect(execution.getCommand(scope, command.commandId)).toEqual(intent);
  });

  it("requires the originating session, run, snapshot and child for each execution record", () => {
    startReview(secondScope);
    execution.startAttempt(scope, { attemptId: command.attemptId });
    const intent = execution.recordIntent(scope, command);

    for (const wrong of [
      { ...scope, originSessionId: "wrong" },
      { ...scope, originAgentRunId: "wrong" },
      { ...scope, sourceSnapshotId: secondScope.sourceSnapshotId },
      { ...scope, sessionScope: secondScope.sessionScope },
      secondScope,
    ]) {
      expect(() => execution.getAttempt(wrong, command.attemptId)).toThrow(/scope/);
      expect(() => execution.getCommand(wrong, command.commandId)).toThrow(/scope/);
      expect(() => execution.claimDispatch(wrong, command)).toThrow(/scope/);
      expect(() =>
        execution.settleCommand(wrong, intent, { state: "blocked", reasonCode: "denied" }),
      ).toThrow(/scope/);
    }

    expect(() => execution.startAttempt(secondScope, { attemptId: command.attemptId })).toThrow(
      /scope/,
    );
    expect(() =>
      execution.startAttempt(secondScope, {
        attemptId: "retry",
        retryOfAttemptId: command.attemptId,
      }),
    ).toThrow(/scope/);
    execution.startAttempt(secondScope, { attemptId: "second-scope-attempt" });
    expect(() =>
      execution.recordIntent(secondScope, { ...command, attemptId: "second-scope-attempt" }),
    ).toThrow(/scope/);
    expect(execution.listCommands(secondScope).commands).toEqual([]);
    expect(db.prepare("pragma foreign_key_check").all()).toEqual([]);
  });

  it("retains an unclaimed intent as pending after reopening and blocks new dispatch on cancellation", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    const intent = execution.recordIntent(scope, command);
    db.close();
    open();
    expect(execution.getCommand(scope, command.commandId)).toEqual(intent);

    transition(scope, { type: "cancel_requested" });
    expect(() => execution.claimDispatch(scope, command)).toThrow(/no longer running/);
    expect(() =>
      execution.recordIntent(scope, { ...command, commandId: "cancelled-review-new-command" }),
    ).toThrow(/no longer running/);
    expect(() => execution.settleCommand(scope, intent, { state: "cancelled" })).toThrow(
      /reason code/,
    );
    expect(
      execution.settleCommand(scope, intent, {
        state: "cancelled",
        reasonCode: "cancelled_before_dispatch",
      }),
    ).toMatchObject({
      resultState: "cancelled",
      dispatchClaimedAt: null,
      dispatchedAt: null,
    });
    expect(execution.claimDispatch(scope, command)).toBe(false);
    expect(execution.finishAttempt(scope, command.attemptId, "cancelled").state).toBe("cancelled");
    transition(scope, { type: "cancel_confirmed" });
  });

  it("keeps a command uncertain when the dispatcher exits after a side effect and before observation", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    const intent = execution.recordIntent(scope, command);
    const marker = join(dir, "fixture-effect.txt");
    expect(execution.claimDispatch(scope, command)).toBe(true);

    // The disposable process observes the committed reservation, then exits before reporting its effect.
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `
      const { appendFileSync } = require('node:fs');
      const { DatabaseSync } = require('node:sqlite');
      const [path, id, marker] = process.argv.slice(1);
      const db = new DatabaseSync(path, { readOnly: true });
      const claim = db.prepare("select 1 from review_command_events where command_id = ? and phase = 'dispatch_claimed'").get(id);
      if (!claim) process.exit(1);
      appendFileSync(marker, 'effect\\n');
      process.exit(73);
    `,
        path,
        command.commandId,
        marker,
      ],
      { timeout: 10_000 },
    );
    expect(child.status, child.stderr.toString()).toBe(73);
    db.close();
    open();

    expect(execution.getCommand(scope, command.commandId)).toMatchObject({
      resultState: "uncertain",
      dispatchedAt: null,
      settledAt: null,
      automaticReplayAllowed: false,
    });
    expect(execution.claimDispatch(scope, command)).toBe(false);
    expect(readFileSync(marker, "utf8")).toBe("effect\n");
    execution.finishAttempt(scope, command.attemptId, "interrupted");
    const retry = execution.startAttempt(scope, {
      attemptId: "attempt-two",
      retryOfAttemptId: command.attemptId,
    });
    const retryIntent = execution.recordIntent(scope, {
      ...command,
      commandId: "command-two",
      attemptId: retry.attemptId,
    });

    expect(retry).toMatchObject({
      retryOfAttemptId: command.attemptId,
      sequence: 2,
      state: "running",
    });
    expect(retryIntent).toMatchObject({ resultState: "pending", sequence: 2 });
    expect(execution.getAttempt(scope, command.attemptId).state).toBe("interrupted");
    expect(execution.getCommand(scope, command.commandId).intentHash).toBe(intent.intentHash);
    expect(execution.getCommand(scope, command.commandId).resultState).toBe("uncertain");
  });

  it("retains the observed dispatch if settlement persistence fails and accepts a later observed result", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    const intent = execution.recordIntent(scope, command);
    execution.claimDispatch(scope, command);
    execution.observeDispatch(scope, intent);
    db.exec(`create trigger fail_result before insert on review_command_events
      when new.phase = 'settled' begin select raise(abort, 'injected write failure'); end;`);
    const outcome = { state: "observed_success", exitCode: 0 } as const;
    expect(() => execution.settleCommand(scope, intent, outcome)).toThrow(/injected write failure/);
    db.close();
    open();

    expect(execution.getCommand(scope, command.commandId)).toMatchObject({
      resultState: "uncertain",
      dispatchedAt: expect.any(String),
      settledAt: null,
    });
    expect(execution.claimDispatch(scope, command)).toBe(false);
    db.exec("drop trigger fail_result");
    expect(execution.settleCommand(scope, intent, outcome).resultState).toBe("observed_success");
    expect(execution.finishAttempt(scope, command.attemptId, "completed").state).toBe("completed");
  });

  it("pages every attempt and command once within the initial sequence range", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    execution.recordIntent(scope, command);
    execution.finishAttempt(scope, command.attemptId, "interrupted");
    execution.startAttempt(scope, {
      attemptId: "attempt-two",
      retryOfAttemptId: command.attemptId,
    });
    execution.recordIntent(scope, {
      ...command,
      commandId: "command-two",
      attemptId: "attempt-two",
    });
    execution.recordIntent(scope, {
      ...command,
      commandId: "command-three",
      attemptId: "attempt-two",
    });

    const firstCommand = execution.listCommands(scope, { limit: 1 });
    const firstAttempt = execution.listAttempts(scope, { limit: 1 });
    expect(firstCommand.commands.map((c) => c.commandId)).toEqual([command.commandId]);
    expect(firstAttempt.attempts.map((a) => a.attemptId)).toEqual([command.attemptId]);
    const commandCursor = firstCommand.nextCursor;
    const attemptCursor = firstAttempt.nextCursor;
    if (!commandCursor || !attemptCursor) throw new Error("Expected a continuation for both pages");

    execution.finishAttempt(scope, "attempt-two", "interrupted");
    execution.startAttempt(scope, { attemptId: "attempt-three", retryOfAttemptId: "attempt-two" });
    execution.recordIntent(scope, {
      ...command,
      commandId: "command-four",
      attemptId: "attempt-three",
    });

    const rest = execution.listCommands(scope, { cursor: commandCursor });
    expect(rest.commands.map((c) => c.commandId)).toEqual(["command-two", "command-three"]);
    expect(rest.nextCursor).toBeNull();
    expect(execution.listAttempts(scope, { cursor: attemptCursor })).toMatchObject({
      attempts: [{ attemptId: "attempt-two" }],
      nextCursor: null,
    });
    expect(execution.listCommands(scope).commands).toHaveLength(4);
    expect(execution.listAttempts(scope).attempts).toHaveLength(3);
    expect(() => execution.listCommands(scope, { cursor: attemptCursor })).toThrow(/cursor/);
    expect(() => execution.listCommands(scope, { limit: 201 })).toThrow(/page size/);
  });

  it("keeps execution history through child cleanup and deletes it with the originating session", () => {
    execution.startAttempt(scope, { attemptId: command.attemptId });
    execution.recordIntent(scope, command);
    execution.claimDispatch(scope, command);
    execution.finishAttempt(scope, command.attemptId, "interrupted");
    execution.startAttempt(scope, {
      attemptId: "attempt-two",
      retryOfAttemptId: command.attemptId,
    });
    execution.recordIntent(scope, {
      ...command,
      commandId: "command-two",
      attemptId: "attempt-two",
    });

    db.prepare("delete from agent_sessions where id = ?").run(scope.sessionScope);
    expect(execution.listCommands(scope).commands).toHaveLength(2);
    expect(() =>
      execution.claimDispatch(scope, {
        ...command,
        commandId: "command-two",
        attemptId: "attempt-two",
      }),
    ).toThrow(/child session is no longer available/);
    db.prepare("delete from agent_sessions where id = ?").run(scope.originSessionId);

    expect(db.prepare("select id from review_attempts").all()).toEqual([]);
    expect(db.prepare("select attempt_id from review_attempt_settlements").all()).toEqual([]);
    expect(db.prepare("select id from review_commands").all()).toEqual([]);
    expect(db.prepare("select command_id from review_command_events").all()).toEqual([]);
    expect(db.prepare("pragma foreign_key_check").all()).toEqual([]);
  });
});
