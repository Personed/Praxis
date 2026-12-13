import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
      "preparation_timeout",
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
    const result = await runConsumerNegativeControlComposition({
      control: "bridge_unavailable",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock(calls) as never,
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
    expect(outcome.preparationFailureKind).toBe("bridge_unavailable");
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
    });
    // No preparationFailureKind seeded → the error fact is missing.
    expect(result.classification).toBe("control_violation");
    const artifact = readArtifact(root, "bridge_unavailable-control.json");
    expect((artifact.violations as string[]).join(" ")).toContain("no factual client error");
  });
});

describe("preparation_timeout", () => {
  it("configures the terminal-failure hook and observes fail-closed with journaled induction", async () => {
    seedReviewAndSettlement("review-1", "child-1", "failed", {
      preparationFailureKind: "preparation_failed",
    });
    const configure = vi.fn(async () => ({ mode: "terminal_fail_before_acquire", oneShot: true }));
    const readEvents = vi.fn(async () => [
      {
        sequence: 2,
        type: "preparation.stall_induced",
        payload: { controlId: "c", probeControlled: true, terminalFailure: true },
        createdAt: now(),
      },
    ]);
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "preparation_timeout",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      configureProbeControl: configure as never,
      readEvents: readEvents as never,
    });
    expect(result.classification).toBe("expected_fail_closed_observed");
    expect(configure).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "terminal_fail_before_acquire" }),
    );
    const artifact = readArtifact(root, "preparation_timeout-control.json");
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    expect((outcome.stallInducedEvent as Record<string, unknown>).type).toBeUndefined();
    expect((outcome.stallInducedEvent as Record<string, unknown>).sequence).toBe(2);
    const induction = artifact.induction as Record<string, unknown>;
    expect(String(induction.productiveWaitUntouched)).toContain("60-minute");
  });

  it("is infrastructure_inconclusive when the probe hook is unavailable — never fabricates", async () => {
    const configure = vi.fn(async () => {
      throw new Error("ProbeControlUnavailable");
    });
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "preparation_timeout",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      configureProbeControl: configure as never,
    });
    expect(result.classification).toBe("infrastructure_inconclusive");
    const artifact = readArtifact(root, "preparation_timeout-control.json");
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
  it("is infrastructure_inconclusive without the harness ready-file env", async () => {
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
  });

  it("post-restart phase observes reconciliation without replay", async () => {
    const root = artifactRoot();
    seedReviewAndSettlement("review-crash", "child-crash", "failed");
    // Pre-crash correlation artifact + ready file already exist (phase 2).
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, "process-crash-phase1.json"),
      JSON.stringify({
        reviewId: "review-crash",
        operationId: "operation-1",
        consumerId: "agent-review:review-crash",
        childSessionId: "child-crash",
      }),
    );
    const readyFile = join(root, "ready");
    writeFileSync(readyFile, "review-crash\n");
    const result = await runConsumerNegativeControlComposition({
      control: "process_crash_and_restart",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      env: { MODUS_REV003_PROBE_CRASH_READY_FILE: readyFile },
      timeoutMs: 300,
    });
    // Lease outcome never persisted → reconciliation not observed within window.
    expect(["infrastructure_inconclusive", "control_violation"]).toContain(result.classification);
    const artifact = readArtifact(root, "process_crash_and_restart-control.json");
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    expect(outcome.sameUserDataPreserved).toBe(true);
    const replay = outcome.replayProhibited as Record<string, unknown>;
    expect(replay.agentRunsObserved).toBe(0);
  });

  it("post-restart phase with persisted reconciliation observes expected recovery", async () => {
    const root = artifactRoot();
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
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, "process-crash-phase1.json"),
      JSON.stringify({
        reviewId: "review-crash",
        operationId: "operation-1",
        consumerId: "agent-review:review-crash",
        childSessionId: "child-crash",
      }),
    );
    const readyFile = join(root, "ready");
    writeFileSync(readyFile, "review-crash\n");
    const result = await runConsumerNegativeControlComposition({
      control: "process_crash_and_restart",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      env: { MODUS_REV003_PROBE_CRASH_READY_FILE: readyFile },
    });
    expect(result.classification).toBe("expected_recovery_observed");
    const artifact = readArtifact(root, "process_crash_and_restart-control.json");
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    // outcome_unknown is factual and never rewritten.
    expect(
      (outcome.bootReconciliation as Record<string, unknown>).leaseCancelOutcomeRaw,
    ).toMatchObject({ outcome: "outcome_unknown" });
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
