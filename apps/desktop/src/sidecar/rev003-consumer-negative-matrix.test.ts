import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp/modus-test" } }));

import {
  insertPendingReviewRuntimeProvenance,
  markReviewRuntimeLeaseCancelOutcome,
  markReviewRuntimeReady,
} from "../main/agent/review-runtime-provenance-store";
import { migrateDatabase } from "../main/db/database";
import {
  parseConsumerProbeControlSelection,
  runConsumerNegativeControlComposition,
} from "./rev003-consumer-negative-matrix";

let db: DatabaseSync;
let dirs: string[];
const now = () => new Date().toISOString();

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  migrateDatabase(db);
  dirs = [];
});

afterEach(() => {
  db.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function artifactRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "consumer-negative-matrix-"));
  dirs.push(dir);
  return join(dir, "raw");
}

function seedBase(): void {
  db.prepare(
    `insert or ignore into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
     values ('seed-workspace', '/tmp/ws', 'ws', 0, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `insert or ignore into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
     values ('seed-session', 'seed-workspace', 'origin', '/tmp/ws', 'active', ?, ?)`,
  ).run(now(), now());
}

function seedOutboxError(reviewId: string, summary: string): void {
  db.prepare(
    "insert into review_result_outbox (review_id, result_id, request_hash, result_json, event_cursor) values (?, ?, ?, ?, ?)",
  ).run(reviewId, `result-${reviewId}`, "a".repeat(64), JSON.stringify({ summary }), 1);
}

function seedReviewAndSettlement(
  reviewId: string,
  childSessionId: string,
  state: string,
  options: {
    withAgentRun?: boolean;
    withProvenance?: boolean;
    preparationFailureKind?: string;
  } = {},
): void {
  seedBase();
  db.prepare(
    `insert into review_runs (
      id, origin_kind, origin_session_id, origin_agent_run_id, origin_message_id,
      origin_request_event_cursor, workspace_id, mode, provider_id, model_id, effort_id,
      model_selection_source, environment_profile_id, policy_snapshot_id, created_at
    ) values (?, 'agent_tool_invocation', 'seed-session', 'agent-run-1', 'message-1', null,
      'seed-workspace', 'review', 'provider', 'model', 'effort',
      'origin-session-user-selection', 'environment', 'policy', ?)`,
  ).run(reviewId, now());
  db.prepare(
    `insert or ignore into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
     values (?, 'seed-workspace', 'child', '/tmp/child', 'active', ?, ?)`,
  ).run(childSessionId, now(), now());
  if (options.withAgentRun) {
    db.prepare(
      "insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at) values (?, ?, ?, 'p', 'completed', ?)",
    ).run(`run-${reviewId}`, childSessionId, "user-message-1", now());
  }
  db.prepare(
    "insert into review_attempts (id, review_id, sequence, started_at) values (?, ?, 1, ?)",
  ).run(`attempt-${reviewId}-1`, reviewId, now());
  db.prepare(
    "insert into review_attempt_settlements (attempt_id, state, ended_at) values (?, ?, ?)",
  ).run(`attempt-${reviewId}-1`, state, now());
  if (options.withProvenance !== false) {
    insertPendingReviewRuntimeProvenance(
      { reviewRunId: reviewId, consumerId: `agent-review:${reviewId}` },
      db,
    );
    markReviewRuntimeReady(
      {
        reviewRunId: reviewId,
        operationId: "operation-1",
        artifactVersion: "1",
        artifactDigest: null,
        manifestSelected: null,
        runtimeEventRefs: [],
        diagnosticRefs: [],
      },
      db,
    );
    if (options.preparationFailureKind) {
      db.prepare(
        "update agent_review_runtime_provenance set preparation_failure_kind = ? where review_id = ?",
      ).run(options.preparationFailureKind, reviewId);
    }
  }
}

function invokeMock(calls: Array<{ channel: string; args?: unknown[] | undefined }>) {
  return vi.fn(async (input: { channel: string; args?: unknown[] }) => {
    calls.push({ channel: input.channel, args: input.args });
    if (input.channel === "review:start") {
      return {
        value: {
          status: "admitted",
          reviewId: "review-1",
          childSessionId: "child-1",
          contextSnapshotId: "ctx-1",
        },
        transport: "renderer_or_host_to_sidecar_websocket_rpc_dispatch",
      };
    }
    if (input.channel === "review:get-runtime-config") {
      return { value: { enabled: true }, transport: "test" };
    }
    return { value: undefined, transport: "test" };
  });
}

function readArtifact(root: string, name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, name), "utf8")) as Record<string, unknown>;
}

describe("control selection", () => {
  it("parses every canonical control and defaults to positive when unset", () => {
    expect(parseConsumerProbeControlSelection(undefined)).toEqual({ control: null });
    expect(parseConsumerProbeControlSelection("")).toEqual({ control: null });
    for (const control of [
      "bridge_unavailable",
      "malformed_runtime_payload",
      "preparation_blocked",
      "consumer_cancelled",
      "process_crash_and_restart",
      "preparation_stall",
      "lease_release_observed",
    ]) {
      expect(parseConsumerProbeControlSelection(control)).toEqual({ control });
    }
  });

  it("fails closed for unknown control values", () => {
    const result = parseConsumerProbeControlSelection("local_execution_fallback");
    expect(result.error).toContain("unknown consumer probe control");
    expect(result.control).toBeUndefined();
    expect(parseConsumerProbeControlSelection("  ").control).toBeNull();
  });
});

describe("bridge_unavailable / malformed_runtime_payload", () => {
  it("observes expected fail-closed with factual error and no execution", async () => {
    seedReviewAndSettlement("review-1", "child-1", "failed", {
      preparationFailureKind: "bridge_unavailable",
    });
    const calls: Array<{ channel: string }> = [];
    const root = artifactRoot();
    seedOutboxError(
      "review-1",
      "Runtime preparation failed before reviewer execution (runtime_readiness_unavailable); the reviewer/model never started, no local fallback was used and no review issues were produced. Kiri RuntimeManager bridge is unavailable: connect ECONNREFUSED",
    );
    const result = await runConsumerNegativeControlComposition({
      control: "bridge_unavailable",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock(calls) as never,
      env: { MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE: "1" },
    });
    expect(result.classification).toBe("expected_fail_closed_observed");
    const artifact = readArtifact(root, "bridge_unavailable-control.json");
    expect(artifact.schemaVersion).toBe(1);
    expect(artifact.controlKind).toBe("bridge_unavailable");
    expect(artifact.controlSelected).toBe("bridge_unavailable");
    expect(artifact.observedStatus).toBe("expected_fail_closed_observed");
    const induction = artifact.induction as Record<string, unknown>;
    expect(induction.probeSide).toBe(true);
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    expect(outcome.agentRunsObserved).toBe(0);
    expect(outcome.modelRequestsObserved).toBe(0);
    expect(outcome.reviewIssuesProducedAsReviewResult).toBe(false);
    expect((outcome.factualErrorEvidence as { detail: string }).detail).toContain(
      "bridge is unavailable",
    );
    // Artifacts are measured factually at execution.
    expect(result.artifactMeasurements?.["bridge_unavailable-control.json"]?.sha256).toMatch(
      /^[0-9a-f]{64}$/,
    );
    expect(result.measurementCoverageComplete).toBe(true);
    // review:start really crossed the transport before measurement.
    expect(calls.map((call) => call.channel)).toContain("review:start");
  });

  it("flags control_violation when the review completes productively despite induction", async () => {
    seedReviewAndSettlement("review-1", "child-1", "completed", { withAgentRun: true });
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "malformed_runtime_payload",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      env: { MODUS_REV003_PROBE_MALFORMED_OPERATION: "ensureReady" },
    });
    expect(result.classification).toBe("control_violation");
    const artifact = readArtifact(root, "malformed_runtime_payload-control.json");
    expect(artifact.observedStatus).toBe("control_violation");
    expect((artifact.violations as string[]).join(" ")).toContain("completed");
  });

  it("flags violation when no factual error distinguishes fail-closed from absence of execution", async () => {
    seedReviewAndSettlement("review-1", "child-1", "failed");
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "bridge_unavailable",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      env: { MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE: "1" },
    });
    // No outbox error persisted → the error fact is missing.
    expect(result.classification).toBe("control_violation");
    const artifact = readArtifact(root, "bridge_unavailable-control.json");
    expect((artifact.violations as string[]).join(" ")).toContain("no factual client error");
  });
});

describe("preparation_stall", () => {
  function stallConfigure() {
    return vi.fn(async () => ({ mode: "stall_before_acquire", oneShot: true }));
  }

  it("observes honest pendency during the stall and records post-stall outcome", async () => {
    // Seed NOTHING terminal up front: the settlement arrives only after the
    // stall window, driven by wall-clock timing like the real product.
    seedBase();
    db.prepare(
      `insert into review_runs (
        id, origin_kind, origin_session_id, origin_agent_run_id, origin_message_id,
        origin_request_event_cursor, workspace_id, mode, provider_id, model_id, effort_id,
        model_selection_source, environment_profile_id, policy_snapshot_id, created_at
      ) values ('review-1', 'agent_tool_invocation', 'seed-session', 'agent-run-1', 'message-1', null,
        'seed-workspace', 'review', 'provider', 'model', 'effort',
        'origin-session-user-selection', 'environment', 'policy', ?)`,
    ).run(now());
    db.prepare(
      `insert or ignore into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
       values ('child-1', 'seed-workspace', 'child', '/tmp/child', 'active', ?, ?)`,
    ).run(now(), now());
    db.prepare(
      "insert into review_attempts (id, review_id, sequence, started_at) values ('attempt-1', 'review-1', 1, ?)",
    ).run(now());
    insertPendingReviewRuntimeProvenance(
      { reviewRunId: "review-1", consumerId: "agent-review:review-1" },
      db,
    );
    const controlIdHolder: string[] = [];
    const configure = vi.fn(async (input: { controlId: string }) => {
      controlIdHolder.push(input.controlId);
      return { mode: "stall_before_acquire", oneShot: true };
    });
    const root = artifactRoot();
    // Mid-flight: after the stall window (800ms), preparation genuinely
    // resumes and completes — readiness then settlement are legitimate.
    const timer = setTimeout(() => {
      markReviewRuntimeReady(
        {
          reviewRunId: "review-1",
          operationId: "operation-1",
          artifactVersion: "1",
          artifactDigest: null,
          manifestSelected: null,
          runtimeEventRefs: [],
          diagnosticRefs: [],
        },
        db,
      );
      db.prepare(
        "insert into review_attempt_settlements (attempt_id, state, ended_at) values ('attempt-1', 'completed', ?)",
      ).run(new Date().toISOString());
    }, 1_400);
    const result = await runConsumerNegativeControlComposition({
      control: "preparation_stall",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      configureProbeControl: configure as never,
      readEvents: vi.fn(async () => [
        {
          sequence: 2,
          type: "preparation.stall_induced",
          payload: { controlId: controlIdHolder[0], probeControlled: true, terminalFailure: false },
          createdAt: now(),
        },
      ]) as never,
      stallMs: 800,
      timeoutMs: 8_000,
    });
    clearTimeout(timer);
    expect(result.classification).toBe("expected_fail_closed_observed");
    const artifact = readArtifact(root, "preparation_stall-control.json");
    expect(artifact.controlKind).toBe("preparation_stall");
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    expect(outcome.inductionConsumed).toBe(true);
    const pendency = outcome.duringStallPendency as Record<string, unknown>;
    expect(pendency.readinessBeforeStallEnd).toBe(false);
    expect(pendency.settlementDuringStall).toBe(null);
    const post = outcome.postStallOutcome as Record<string, unknown>;
    expect((post.settlement as Record<string, unknown>).state).toBe("completed");
    expect(String(outcome.timeoutFiringCoverage)).toContain("NOT measured");
    const induction = artifact.induction as Record<string, unknown>;
    expect(String(induction.scopeDocumentation)).toContain("productive 60-minute timeout");
  });

  it("violates when readiness is fabricated during the stall window", async () => {
    seedReviewAndSettlement("review-1", "child-1", "completed", { withAgentRun: true });
    // Provenance already ready BEFORE the stall ends — fabricated readiness.
    const controlIdHolder: string[] = [];
    const configure = vi.fn(async (input: { controlId: string }) => {
      controlIdHolder.push(input.controlId);
      return { mode: "stall_before_acquire", oneShot: true };
    });
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "preparation_stall",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      configureProbeControl: configure as never,
      readEvents: vi.fn(async () => [
        {
          sequence: 2,
          type: "preparation.stall_induced",
          payload: { controlId: controlIdHolder[0], probeControlled: true, terminalFailure: false },
          createdAt: now(),
        },
      ]) as never,
      stallMs: 900,
      timeoutMs: 2_000,
    });
    expect(result.classification).toBe("control_violation");
    const artifact = readArtifact(root, "preparation_stall-control.json");
    expect((artifact.violations as string[]).join(" ")).toContain("fabricated readiness");
  });

  it("is infrastructure_inconclusive when the stall induction is not consumed", async () => {
    seedBase();
    db.prepare(
      `insert into review_runs (
        id, origin_kind, origin_session_id, origin_agent_run_id, origin_message_id,
        origin_request_event_cursor, workspace_id, mode, provider_id, model_id, effort_id,
        model_selection_source, environment_profile_id, policy_snapshot_id, created_at
      ) values ('review-1', 'agent_tool_invocation', 'seed-session', 'agent-run-1', 'message-1', null,
        'seed-workspace', 'review', 'provider', 'model', 'effort',
        'origin-session-user-selection', 'environment', 'policy', ?)`,
    ).run(now());
    insertPendingReviewRuntimeProvenance(
      { reviewRunId: "review-1", consumerId: "agent-review:review-1" },
      db,
    );
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "preparation_stall",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      configureProbeControl: stallConfigure() as never,
      // No stall event ever journaled: hook not consumed (cache/existing install).
      readEvents: vi.fn(async () => []) as never,
      stallMs: 500,
      timeoutMs: 1_200,
    });
    expect(result.classification).toBe("infrastructure_inconclusive");
    const artifact = readArtifact(root, "preparation_stall-control.json");
    expect(artifact.observedStatus).toBe("infrastructure_inconclusive");
  });

  it("is infrastructure_inconclusive when the probe hook is unavailable — never fabricates", async () => {
    const configure = vi.fn(async () => {
      throw new Error("ProbeControlUnavailable");
    });
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "preparation_stall",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      configureProbeControl: configure as never,
    });
    expect(result.classification).toBe("infrastructure_inconclusive");
    const artifact = readArtifact(root, "preparation_stall-control.json");
    expect(artifact.observedStatus).toBe("infrastructure_inconclusive");
  });
});

describe("preparation_blocked", () => {
  it("is infrastructure_inconclusive when the unprivileged induction is not factual", async () => {
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "preparation_blocked",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      probeIdentity: () => ({ uid: 0, sudoAvailable: true }),
    });
    expect(result.classification).toBe("infrastructure_inconclusive");
    const artifact = readArtifact(root, "preparation_blocked-control.json");
    expect(artifact.observedStatus).toBe("infrastructure_inconclusive");
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    expect((outcome.identityFacts as Record<string, unknown>).uid).toBe(0);
  });

  it("observes fail-closed when running factually unprivileged", async () => {
    seedReviewAndSettlement("review-1", "child-1", "failed", {
      preparationFailureKind: "preparation_environment",
    });
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "preparation_blocked",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      probeIdentity: () => ({ uid: 65534, sudoAvailable: false }),
    });
    expect(result.classification).toBe("expected_fail_closed_observed");
  });
});

describe("consumer_cancelled", () => {
  it("invokes agent:abort on the ORIGIN session and observes cancellation with raw lease outcome", async () => {
    seedReviewAndSettlement("review-1", "child-1", "cancelled");
    const calls: Array<{ channel: string; args?: unknown[] | undefined }> = [];
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "consumer_cancelled",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock(calls) as never,
      configureProbeControl: vi.fn(async () => ({})) as never,
      readEvents: vi.fn(async () => []) as never,
    });
    expect(result.classification).toBe("expected_cancellation_observed");
    const abortCall = calls.find((call) => call.channel === "agent:abort");
    expect(abortCall).toBeDefined();
    expect(typeof abortCall?.args?.[0]).toBe("string");
    const artifact = readArtifact(root, "consumer_cancelled-control.json");
    const induction = artifact.induction as Record<string, unknown>;
    expect(String(induction.mechanism)).toContain("agent:abort");
    expect((induction.synchronization as Record<string, unknown>).mode).toBe(
      "stall_before_acquire",
    );
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    expect((outcome.settlement as Record<string, unknown>).state).toBe("cancelled");
    expect(String(outcome.leaseOutcomeHonesty)).toContain("never rewritten");
  });

  it("violates when settlement is not cancelled", async () => {
    seedReviewAndSettlement("review-1", "child-1", "completed", { withAgentRun: true });
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "consumer_cancelled",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      configureProbeControl: vi.fn(async () => ({})) as never,
      readEvents: vi.fn(async () => []) as never,
    });
    expect(result.classification).toBe("control_violation");
  });
});

describe("lease_release_observed", () => {
  it("derives release strictly and documents the difference from the positive artifact", async () => {
    seedReviewAndSettlement("review-1", "child-1", "completed", { withAgentRun: true });
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-1",
        outcome: {
          outcome: "confirmed_cancelled",
          consumerId: "agent-review:review-1",
          operationId: "operation-1",
          cancelIntentPersisted: true,
          stopSharedInstallation: false,
          observedCancellation: true,
          automaticCleanupReplayAllowed: false,
        },
        runtimeEventRefs: [],
      },
      db,
    );
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "lease_release_observed",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      readEvents: vi.fn(async () => []) as never,
    });
    expect(result.classification).toBe("expected_lease_release_observed");
    const artifact = readArtifact(root, "lease_release_observed-control.json");
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    expect(outcome.leaseCancelOutcome).toBe("release_observed");
    expect((outcome.rawOutcome as Record<string, unknown>).outcome).toBe("confirmed_cancelled");
    const induction = artifact.induction as Record<string, unknown>;
    expect(String(induction.differenceFromPositiveObservation)).toContain("structured control");
  });

  it("never rewrites outcome_unknown — control violation, not fabrication", async () => {
    seedReviewAndSettlement("review-1", "child-1", "completed", { withAgentRun: true });
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-1",
        outcome: {
          outcome: "outcome_unknown",
          consumerId: "agent-review:review-1",
          cancelIntentPersisted: true,
          stopSharedInstallation: true,
          observedCancellation: false,
          automaticCleanupReplayAllowed: false,
        },
        runtimeEventRefs: [],
      },
      db,
    );
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "lease_release_observed",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      readEvents: vi.fn(async () => []) as never,
    });
    expect(result.classification).toBe("control_violation");
    const artifact = readArtifact(root, "lease_release_observed-control.json");
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    expect(outcome.leaseCancelOutcome).toBe("not_derivable");
    expect((outcome.rawOutcome as Record<string, unknown>).outcome).toBe("outcome_unknown");
  });
});

describe("process_crash_and_restart", () => {
  it("is infrastructure_inconclusive without the harness phase env", async () => {
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "process_crash_and_restart",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      env: {},
    });
    expect(result.classification).toBe("infrastructure_inconclusive");
    const artifact = readArtifact(root, "process_crash_and_restart-control.json");
    expect(artifact.observedStatus).toBe("infrastructure_inconclusive");
  });

  it("phase 1 reports inconclusive when the SIGKILL boundary never occurs", async () => {
    seedBase();
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "process_crash_and_restart",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      env: { MODUS_REV003_PROBE_CRASH_PHASE: "1" },
      timeoutMs: 400,
    });
    expect(result.classification).toBe("infrastructure_inconclusive");
    const artifact = readArtifact(root, "process_crash_and_restart-control.json");
    expect(String(artifact.observedOutcome)).toContain("not SIGKILLed");
  });

  it("post-restart phase observes reconciliation with multi-fact durable non-execution", async () => {
    seedReviewAndSettlement("review-crash", "child-crash", "failed");
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          outcome: "outcome_unknown",
          consumerId: "agent-review:review-crash",
          cancelIntentPersisted: true,
          stopSharedInstallation: true,
          observedCancellation: false,
          automaticCleanupReplayAllowed: false,
        },
        runtimeEventRefs: [],
      },
      db,
    );
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "process_crash_and_restart",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      env: { MODUS_REV003_PROBE_CRASH_PHASE: "2" },
      timeoutMs: 400,
    });
    expect(result.classification).toBe("expected_recovery_observed");
    const artifact = readArtifact(root, "process_crash_and_restart-control.json");
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    expect(outcome.sameUserDataPreserved).toBe(true);
    const facts = outcome.nonExecutionFacts as Record<string, unknown>;
    // Backend-adjudicated: never hard-coded 0 — explicit not_measurable.
    expect(facts.modelRequestsObserved).toBe("not_measurable_post_restart");
    expect(facts.agentRunsObserved).toBe(0);
    expect(facts.transcriptEventsDelta).toBe(0);
    expect(facts.leaseTerminalStateStable).toBe(true);
    const reconciliation = outcome.bootReconciliation as Record<string, unknown>;
    expect((reconciliation.leaseCancelOutcomeRaw as Record<string, unknown>).outcome).toBe(
      "outcome_unknown",
    );
  });

  it("violates when reviewer dispatch rows exist post-restart (replay)", async () => {
    seedReviewAndSettlement("review-crash", "child-crash", "failed", { withAgentRun: true });
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          outcome: "outcome_unknown",
          consumerId: "agent-review:review-crash",
          cancelIntentPersisted: true,
          stopSharedInstallation: true,
          observedCancellation: false,
          automaticCleanupReplayAllowed: false,
        },
        runtimeEventRefs: [],
      },
      db,
    );
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "process_crash_and_restart",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      env: { MODUS_REV003_PROBE_CRASH_PHASE: "2" },
      timeoutMs: 400,
    });
    expect(result.classification).toBe("control_violation");
    const artifact = readArtifact(root, "process_crash_and_restart-control.json");
    expect((artifact.violations as string[]).join(" ")).toContain("replay");
  });

  it("is infrastructure_inconclusive when correlation is ambiguous (multiple provenance rows)", async () => {
    seedReviewAndSettlement("review-crash", "child-crash", "failed");
    seedReviewAndSettlement("review-other", "child-other", "failed");
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "process_crash_and_restart",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      env: { MODUS_REV003_PROBE_CRASH_PHASE: "2" },
      timeoutMs: 400,
    });
    expect(result.classification).toBe("infrastructure_inconclusive");
    const artifact = readArtifact(root, "process_crash_and_restart-control.json");
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    expect(String(outcome.reason)).toContain("ambiguous");
  });

  it("is infrastructure_inconclusive when reconciliation is not persisted within the window", async () => {
    seedReviewAndSettlement("review-crash", "child-crash", "failed");
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "process_crash_and_restart",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      env: { MODUS_REV003_PROBE_CRASH_PHASE: "2" },
      timeoutMs: 400,
    });
    expect(result.classification).toBe("infrastructure_inconclusive");
    const artifact = readArtifact(root, "process_crash_and_restart-control.json");
    expect(artifact.observedStatus).toBe("infrastructure_inconclusive");
  });
});

describe("artifact integrity", () => {
  it("never leaks the RPC token or emits proof_pass in artifacts", async () => {
    seedReviewAndSettlement("review-1", "child-1", "failed", {
      preparationFailureKind: "bridge_unavailable",
    });
    const root = artifactRoot();
    const token = "super-secret-rpc-token";
    await runConsumerNegativeControlComposition({
      control: "bridge_unavailable",
      rpcPort: 1,
      rpcToken: token,
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
    });
    const artifact = readFileSync(join(root, "bridge_unavailable-control.json"), "utf8");
    expect(artifact).not.toContain(token);
    expect(artifact).not.toContain("proof_pass");
  });
});
