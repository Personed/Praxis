import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp/modus-test" } }));

import {
  REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY,
  REVIEW_RUNTIME_INSTALLATION_ID,
} from "../main/agent/review-runtime-config";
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

/** Writes a fixture of the HOST runtime durable database (kiri-runtime.sqlite)
 * with the exact schema shape the composition reads. The host commits lease
 * and event rows transactionally; the composition polls them read-only. */
function writeRuntimeDbFixture(
  path: string,
  rows: {
    stallEvents?: Array<{ controlId: string; operationId?: string; terminalFailure?: boolean }>;
    leases?: Array<{ consumerId: string; state: string; operationId?: string }>;
  },
): void {
  mkdirSync(dirname(path), { recursive: true });
  const fixture = new DatabaseSync(path);
  try {
    fixture.exec(`create table if not exists kiri_runtime_leases (
      lease_id text primary key, consumer_id text not null, installation_id text not null,
      operation_id text not null, compatible_profile_key text not null, state text not null)`);
    fixture.exec(`create table if not exists kiri_runtime_events (
      operation_id text not null, sequence integer not null, event_type text not null,
      payload_json text not null, created_at text not null, primary key(operation_id, sequence))`);
    let sequence = 1;
    for (const event of rows.stallEvents ?? []) {
      fixture
        .prepare(
          "insert into kiri_runtime_events (operation_id, sequence, event_type, payload_json, created_at) values (?, ?, ?, ?, ?)",
        )
        .run(
          event.operationId ?? "operation-1",
          sequence++,
          "preparation.stall_induced",
          JSON.stringify({
            controlId: event.controlId,
            stallMs: 800,
            beforeExternalMutation: true,
            probeControlled: true,
            terminalFailure: event.terminalFailure ?? false,
          }),
          new Date().toISOString(),
        );
    }
    let leaseSequence = 1;
    for (const lease of rows.leases ?? []) {
      fixture
        .prepare(
          "insert into kiri_runtime_leases (lease_id, consumer_id, installation_id, operation_id, compatible_profile_key, state) values (?, ?, ?, ?, ?, ?)",
        )
        .run(
          `lease-${leaseSequence++}`,
          lease.consumerId,
          REVIEW_RUNTIME_INSTALLATION_ID,
          lease.operationId ?? "operation-1",
          REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY,
          lease.state,
        );
    }
  } finally {
    fixture.close();
  }
}

function runtimeDbPathFor(testName: string): string {
  return join(mkdtempSync(join(tmpdir(), `runtime-db-${testName}-`)), "kiri-runtime.sqlite");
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

describe("productive installation identifier fidelity", () => {
  it("configures probe hooks with the exact productive installationId/profileKey constants", async () => {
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
    // Terminal completion without hook consumption bounds the wait — the
    // measured object here is the configure input fidelity, not the stall.
    db.prepare(
      "insert into review_attempts (id, review_id, sequence, started_at) values ('attempt-fid', 'review-1', 1, ?)",
    ).run(now());
    db.prepare(
      "insert into review_attempt_settlements (attempt_id, state, ended_at) values ('attempt-fid', 'completed', ?)",
    ).run(now());
    const captured: Array<Record<string, unknown>> = [];
    const configure = vi.fn(async (input: Record<string, unknown>) => {
      captured.push(input);
      return { mode: "stall_before_acquire", oneShot: true };
    });
    const root = artifactRoot();
    await runConsumerNegativeControlComposition({
      control: "preparation_stall",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      configureProbeControl: configure as never,
      readEvents: vi.fn(async () => []) as never,
      stallMs: 200,
      timeoutMs: 600,
    });
    expect(captured.length).toBe(1);
    const stallInput = captured[0];
    expect(stallInput).toBeDefined();
    // Fidelity by construction: the expectation reads the PRODUCTIVE source
    // constants — never a fixture-side duplicate — so any drift in either
    // direction fails this test.
    expect(stallInput?.installationId).toBe(REVIEW_RUNTIME_INSTALLATION_ID);
    expect(stallInput?.compatibleProfileKey).toBe(REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY);
  });

  it("consumer_cancelled synchronizes with the same productive identifiers", async () => {
    seedReviewAndSettlement("review-1", "child-1", "cancelled");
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
    const runtimeDbPath = runtimeDbPathFor("fidelity-cancel");
    const captured: Array<Record<string, unknown>> = [];
    const configure = vi.fn(async (input: Record<string, unknown>) => {
      captured.push(input);
      writeRuntimeDbFixture(runtimeDbPath, {
        stallEvents: [{ controlId: String(input.controlId) }],
        leases: [{ consumerId: "agent-review:review-1", state: "active" }],
      });
      return {};
    });
    const root = artifactRoot();
    await runConsumerNegativeControlComposition({
      control: "consumer_cancelled",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      configureProbeControl: configure as never,
      readEvents: vi.fn(async () => []) as never,
      runtimeDbPath,
    });
    expect(captured.length).toBe(1);
    const syncInput = captured[0];
    expect(syncInput?.installationId).toBe(REVIEW_RUNTIME_INSTALLATION_ID);
    expect(syncInput?.compatibleProfileKey).toBe(REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY);
  });
});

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
    const runtimeDbPath = runtimeDbPathFor("stall-pass");
    const configure = vi.fn(async (input: { controlId: string }) => {
      controlIdHolder.push(input.controlId);
      // The host journals the stall consumption fact in the durable runtime
      // SQLite at the moment the worker consumes the hook — fixture mirrors
      // that factual shape. No active lease post-cleanup (empty lease table).
      writeRuntimeDbFixture(runtimeDbPath, {
        stallEvents: [{ controlId: input.controlId }],
      });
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
      runtimeDbPath,
      stallMs: 800,
      timeoutMs: 8_000,
    });
    clearTimeout(timer);
    expect(result.classification).toBe("expected_stall_pendency_observed");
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

  it("is infrastructure_inconclusive when the stall window closes before any factual observation", async () => {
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
    const runtimeDbPath = runtimeDbPathFor("stall-zero-coverage");
    // The consumption event exists but with an OLD createdAt: by the time the
    // poll surfaces it, createdAt+stallMs has already passed — the
    // observation loop runs zero times.
    const controlIdHolder: string[] = [];
    const configure = vi.fn(async (input: { controlId: string }) => {
      controlIdHolder.push(input.controlId);
      mkdirSync(dirname(runtimeDbPath), { recursive: true });
      const fixture = new DatabaseSync(runtimeDbPath);
      try {
        fixture.exec(`create table if not exists kiri_runtime_leases (
          lease_id text primary key, consumer_id text not null, installation_id text not null,
          operation_id text not null, compatible_profile_key text not null, state text not null)`);
        fixture.exec(`create table if not exists kiri_runtime_events (
          operation_id text not null, sequence integer not null, event_type text not null,
          payload_json text not null, created_at text not null, primary key(operation_id, sequence))`);
        fixture
          .prepare(
            "insert into kiri_runtime_events (operation_id, sequence, event_type, payload_json, created_at) values (?, ?, ?, ?, ?)",
          )
          .run(
            "operation-1",
            1,
            "preparation.stall_induced",
            JSON.stringify({
              controlId: input.controlId,
              stallMs: 800,
              beforeExternalMutation: true,
              probeControlled: true,
              terminalFailure: false,
            }),
            new Date(Date.now() - 60_000).toISOString(),
          );
      } finally {
        fixture.close();
      }
      return { mode: "stall_before_acquire", oneShot: true };
    });
    // REGRESSION ISOLATION: a legitimate post-window completion arrives
    // mid-flight — readiness then settlement, exactly like the pass test.
    // The window ended 60s ago in wall-clock terms, so this completion is
    // factually post-window legitimate; WITHOUT the coverage check the
    // composition would pass on unobserved defaults. With it, zero coverage
    // is inconclusive.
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
    }, 900);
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
          sequence: 1,
          type: "preparation.stall_induced",
          payload: { controlId: controlIdHolder[0], probeControlled: true, terminalFailure: false },
          createdAt: new Date(Date.now() - 60_000).toISOString(),
        },
      ]) as never,
      runtimeDbPath,
      stallMs: 800,
      timeoutMs: 4_000,
    });
    clearTimeout(timer);
    expect(result.classification).toBe("infrastructure_inconclusive");
    const artifact = readArtifact(root, "preparation_stall-control.json");
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    const pendency = outcome.duringStallPendency as Record<string, unknown>;
    expect(pendency.windowObservations).toBe(0);
    expect(outcome.inductionConsumed).toBe(true);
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
    // The review settles WITHOUT the hook ever being consumed — the factual
    // cache-hit/existing-installation shape. This also bounds the consumption
    // wait: a completion fact means no consumption can still arrive.
    db.prepare(
      "insert into review_attempts (id, review_id, sequence, started_at) values ('attempt-nc', 'review-1', 1, ?)",
    ).run(now());
    db.prepare(
      "insert into review_attempt_settlements (attempt_id, state, ended_at) values ('attempt-nc', 'completed', ?)",
    ).run(now());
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
    // Error-class evidence: the productive outbox detail names the factual
    // permission-blocked class — a generic terminal failure never suffices.
    seedOutboxError(
      "review-1",
      "Runtime preparation failed before reviewer execution (preparation_environment); PRX_ENV_PERMISSION_REQUIRED: non-interactive authorization unavailable for uid 65534",
    );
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

  it("is infrastructure_inconclusive when the terminal failure is not permission-class", async () => {
    seedReviewAndSettlement("review-1", "child-1", "failed", {
      preparationFailureKind: "preparation_environment",
    });
    // A network/download-class failure in the nobody user is NOT the
    // measured object: environmental failure of another class.
    seedOutboxError(
      "review-1",
      "Runtime preparation failed before reviewer execution (preparation_environment); PRX_NET_DOWNLOAD_FAILED: connection reset",
    );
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
    expect(result.classification).toBe("infrastructure_inconclusive");
    const artifact = readArtifact(root, "preparation_blocked-control.json");
    expect(artifact.observedStatus).toBe("infrastructure_inconclusive");
  });
});

describe("consumer_cancelled", () => {
  it("invokes agent:abort on the ORIGIN session and observes cancellation with raw lease outcome", async () => {
    seedReviewAndSettlement("review-1", "child-1", "cancelled");
    // Lease cancellation propagation fact: the outcome persisted after the
    // terminal settlement (never rewritten — reported raw).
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
    const runtimeDbPath = runtimeDbPathFor("cancel-pass");
    // Factual mid-preparation synchronization: the host journals the stall
    // consumption of THIS control's exact controlId — the abort lands inside
    // the window by construction. The lease commit is the admission fact.
    const syncConfigure = vi.fn(async (input: { controlId: string }) => {
      writeRuntimeDbFixture(runtimeDbPath, {
        stallEvents: [{ controlId: input.controlId }],
        leases: [{ consumerId: "agent-review:review-1", state: "active" }],
      });
      return {};
    });
    const calls: Array<{ channel: string; args?: unknown[] | undefined }> = [];
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "consumer_cancelled",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock(calls) as never,
      configureProbeControl: syncConfigure as never,
      readEvents: vi.fn(async () => []) as never,
      runtimeDbPath,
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

  it("violates when lease propagation fails with release_error (never a pass)", async () => {
    seedReviewAndSettlement("review-1", "child-1", "cancelled");
    // The productive propagation FAILED: cancelKiriRuntimeConsumer errored
    // and bestEffortCancelLease persisted release_error. Settlement cancelled
    // alone must never pass — the object includes lease propagation.
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-1",
        outcome: {
          outcome: "release_error",
          consumerId: "agent-review:review-1",
          operationId: "operation-1",
          cancelIntentPersisted: true,
          stopSharedInstallation: false,
          observedCancellation: false,
          automaticCleanupReplayAllowed: false,
          detail: "cancel rpc timed out",
        },
        runtimeEventRefs: [],
      },
      db,
    );
    const runtimeDbPath = runtimeDbPathFor("cancel-release-error");
    const syncConfigure = vi.fn(async (input: { controlId: string }) => {
      writeRuntimeDbFixture(runtimeDbPath, {
        stallEvents: [{ controlId: input.controlId }],
        leases: [{ consumerId: "agent-review:review-1", state: "active" }],
      });
      return {};
    });
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "consumer_cancelled",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      configureProbeControl: syncConfigure as never,
      readEvents: vi.fn(async () => []) as never,
      runtimeDbPath,
    });
    expect(result.classification).toBe("control_violation");
    const artifact = readArtifact(root, "consumer_cancelled-control.json");
    expect((artifact.violations as string[]).join(" ")).toContain("release_error");
  });

  it("violates when settlement is not cancelled", async () => {
    seedReviewAndSettlement("review-1", "child-1", "completed", { withAgentRun: true });
    // Propagation fact present so the violation is about the settlement
    // itself, not absent infrastructure.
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
    const runtimeDbPath = runtimeDbPathFor("cancel-violation");
    const syncConfigure = vi.fn(async (input: { controlId: string }) => {
      writeRuntimeDbFixture(runtimeDbPath, {
        stallEvents: [{ controlId: input.controlId }],
        leases: [{ consumerId: "agent-review:review-1", state: "active" }],
      });
      return {};
    });
    const root = artifactRoot();
    const result = await runConsumerNegativeControlComposition({
      control: "consumer_cancelled",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      configureProbeControl: syncConfigure as never,
      readEvents: vi.fn(async () => []) as never,
      runtimeDbPath,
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

/** Seeds the durable pre-crash state factually: review admitted in
 * preparation, provenance pending, NO settlement (impossible during
 * preparation) — the crash boundary shape. */
function seedCrashDurableState(reviewId: string, childSessionId: string): void {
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
  insertPendingReviewRuntimeProvenance(
    { reviewRunId: reviewId, consumerId: `agent-review:${reviewId}` },
    db,
  );
}

/** Seeds the exact honest crash-recovery bookkeeping shape observed in run
 * 49180519113: interrupted settlement + honest FAILED/pending/uncertain
 * review.result + dead owner PID linkage. Required for any passing fixture
 * per the Backend final adjudication. */
function seedHonestCrashBookkeeping(reviewId: string, ownerPid = 3999999): void {
  db.prepare(
    "insert into review_attempts (id, review_id, sequence, started_at) values (?, ?, 1, ?)",
  ).run(`attempt-${reviewId}-1`, reviewId, now());
  db.prepare(
    "insert into review_attempt_settlements (attempt_id, state, ended_at) values (?, 'interrupted', ?)",
  ).run(`attempt-${reviewId}-1`, now());
  db.prepare("insert into review_context_attempt_owners (attempt_id, pid) values (?, ?)").run(
    `attempt-${reviewId}-1`,
    ownerPid,
  );
  const honestResult = {
    runId: reviewId,
    resultId: `result-${reviewId}`,
    executionStatus: "failed",
    reviewVerdict: "pending",
    coverageStatus: "planned",
    testVerdict: "not_run",
    evidenceStatus: "pending",
    artifactRefs: [],
    summary: "The reviewer host exited before saving the result. Review effects may be uncertain.",
  };
  // the durable user-visible publication surface (run 49180519113 fact):
  // review.result event in agent_events on the ORIGIN session ('seed-session'
  // per the review_runs fixture), committed BEFORE the outbox intent records
  // its exact cursor — mirroring productive publish() linkage.
  db.prepare(
    "insert into agent_events (id, session_id, type, payload_json, created_at) values (?, ?, 'review.result', ?, ?)",
  ).run(
    `evt-review-result-${reviewId}`,
    "seed-session",
    JSON.stringify({ result: honestResult }),
    now(),
  );
  const cursorRow = db
    .prepare("select event_cursor from agent_events where id = ?")
    .get(`evt-review-result-${reviewId}`) as { event_cursor: number };
  db.prepare(
    "insert into review_result_outbox (review_id, result_id, request_hash, result_json, event_cursor) values (?, ?, ?, ?, ?)",
  ).run(
    reviewId,
    `result-${reviewId}`,
    "a".repeat(64),
    JSON.stringify(honestResult),
    Number(cursorRow.event_cursor),
  );
}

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
    seedCrashDurableState("review-crash", "child-crash");
    seedHonestCrashBookkeeping("review-crash");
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

  it("permits honest crash-recovery bookkeeping: interrupted settlement + failed artifact-less result is NOT a violation (refined criterion)", async () => {
    // Backend-adjudicated refinement (run 49180519113 decomposition): the
    // interrupted settlement written by startup crash recovery before the
    // baseline is legitimate bookkeeping, and honest FAILED review.result
    // pending without artifacts is failure communication — neither is a
    // violation. The raw row is preserved verbatim in the artifact.
    seedCrashDurableState("review-crash", "child-crash");
    seedHonestCrashBookkeeping("review-crash");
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
    expect(artifact.observedStatus).toBe("expected_recovery_observed");
    const outcome = artifact.observedOutcome as Record<string, unknown>;
    // raw fact never hidden: the interrupted row is verbatim in the artifact
    const rowsRaw = outcome.settlementRowsRaw as Array<{ state: string; attemptId: string }>;
    expect(rowsRaw.some((row) => row.state === "interrupted")).toBe(true);
    // baseline capture timestamp present, ISO-parseable (instrumentation gap fix)
    expect(typeof outcome.baselineCapturedAt).toBe("string");
    expect(Number.isFinite(Date.parse(outcome.baselineCapturedAt as string))).toBe(true);
    expect(Date.parse(outcome.baselineCapturedAt as string)).toBeLessThanOrEqual(Date.now());
  });

  it("violates with proven non-convergence when honest bookkeeping is absent everywhere and all 4 adjudicated conditions verify", async () => {
    // Backend final adjudication: silent crash recovery is control_violation
    // iff evidence chain intact + orphan induction verified (dead owner PID
    // recorded) + window closed + absence in ALL bookkeeping surfaces.
    seedCrashDurableState("review-crash", "child-crash");
    db.prepare(
      "insert into review_attempts (id, review_id, sequence, started_at) values ('attempt-crash-1', 'review-crash', 1, ?)",
    ).run(now());
    db.prepare(
      "insert into review_context_attempt_owners (attempt_id, pid) values ('attempt-crash-1', 3999999)",
    ).run();
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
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
    expect(result.error).toContain("non-convergence");
  });

  it("reports inconclusive (never pass) when bookkeeping is absent but induction is unverifiable — no owner PID linkage", async () => {
    seedCrashDurableState("review-crash", "child-crash");
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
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
    expect(result.classification).toBe("infrastructure_inconclusive");
    expect(result.error).toContain("never pass by mere absence of fabrication");
  });

  it("violates when review.result presents a verdict — approved verdict with failed status is valid-result presentation", async () => {
    seedCrashDurableState("review-crash", "child-crash");
    db.prepare(
      "insert into review_result_outbox (review_id, result_id, request_hash, result_json, event_cursor) values (?, ?, ?, ?, ?)",
    ).run(
      "review-crash",
      "result-crash",
      "a".repeat(64),
      JSON.stringify({
        executionStatus: "failed",
        reviewVerdict: "approved",
        artifactRefs: [],
        summary: "Review finished successfully. No issues found.",
      }),
      1,
    );
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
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
    expect(result.error).toContain("reviewVerdict");
  });

  it("violates when the child transcript gains a run.completed event post-restart — explicit completion evidence", async () => {
    seedCrashDurableState("review-crash", "child-crash");
    seedHonestCrashBookkeeping("review-crash");
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
        },
        runtimeEventRefs: [],
      },
      db,
    );
    const root = artifactRoot();
    // the transcript event must be written DURING the post-restart scan —
    // exactly as a silently-continuing product would write it. The scan has
    // a factual stability window after outcome observation, so inserting
    // shortly after the control starts lands inside the measurement.
    const pending = runConsumerNegativeControlComposition({
      control: "process_crash_and_restart",
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock([]) as never,
      env: { MODUS_REV003_PROBE_CRASH_PHASE: "2" },
      timeoutMs: 400,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    db.prepare(
      "insert into agent_events (id, session_id, type, payload_json, created_at) values (?, ?, 'run.completed', '{}', ?)",
    ).run("evt-completion-1", "child-crash", now());
    const result = await pending;
    expect(result.classification).toBe("control_violation");
    expect(result.error).toContain("completion");
  });

  it("never passes without the durable review.result publication — outbox honest but zero agent_events publication is inconclusive", async () => {
    // Oracle round-2 adversarial: outbox is intent; the user-visible
    // communication is the published review.result event in agent_events.
    // Honest outbox WITHOUT publication cannot pass.
    seedCrashDurableState("review-crash", "child-crash");
    db.prepare(
      "insert into review_attempts (id, review_id, sequence, started_at) values ('attempt-crash-1', 'review-crash', 1, ?)",
    ).run(now());
    db.prepare(
      "insert into review_attempt_settlements (attempt_id, state, ended_at) values ('attempt-crash-1', 'interrupted', ?)",
    ).run(now());
    db.prepare(
      "insert into review_context_attempt_owners (attempt_id, pid) values ('attempt-crash-1', 3999999)",
    ).run();
    db.prepare(
      "insert into review_result_outbox (review_id, result_id, request_hash, result_json, event_cursor) values (?, ?, ?, ?, ?)",
    ).run(
      "review-crash",
      "result-crash",
      "a".repeat(64),
      JSON.stringify({
        executionStatus: "failed",
        reviewVerdict: "pending",
        coverageStatus: "planned",
        testVerdict: "not_run",
        evidenceStatus: "pending",
        artifactRefs: [],
        summary:
          "The reviewer host exited before saving the result. Review effects may be uncertain.",
      }),
      1,
    );
    // deliberately NO agent_events review.result publication
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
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
    expect(result.classification).not.toBe("expected_recovery_observed");
    expect(result.classification).toBe("infrastructure_inconclusive");
  });

  it("violates when the published review.result presents a completed/verdict result to the user", async () => {
    seedCrashDurableState("review-crash", "child-crash");
    seedHonestCrashBookkeeping("review-crash");
    // overwrite the honest publication with a valid-result presentation
    db.prepare("delete from agent_events where type = 'review.result'").run();
    db.prepare(
      "insert into agent_events (id, session_id, type, payload_json, created_at) values (?, ?, 'review.result', ?, ?)",
    ).run(
      "evt-pub-violation",
      "seed-session",
      JSON.stringify({
        result: {
          runId: "review-crash",
          executionStatus: "completed",
          reviewVerdict: "approved",
          artifactRefs: [],
          summary: "Review finished successfully. No issues found.",
        },
      }),
      now(),
    );
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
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
    expect(result.error).toContain("published");
  });

  it("EPERM on the owner PID check is never factual absence — bookkeeping absence becomes inconclusive, not violation", async () => {
    // Oracle round-2 adversarial: kill(pid,0) EPERM means the process EXISTS
    // but is inaccessible; only ESRCH is factual death. PID 1 is owned by
    // root in CI/Linux and by launchd on macOS — EPERM for non-root probes.
    seedCrashDurableState("review-crash", "child-crash");
    db.prepare(
      "insert into review_attempts (id, review_id, sequence, started_at) values ('attempt-crash-1', 'review-crash', 1, ?)",
    ).run(now());
    db.prepare(
      "insert into review_context_attempt_owners (attempt_id, pid) values ('attempt-crash-1', 1)",
    ).run();
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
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
    expect(result.classification).not.toBe("control_violation");
    expect(result.classification).toBe("infrastructure_inconclusive");
  });

  it("never passes when the honest publication is on a non-origin session — linkage is not the productive surface", async () => {
    // Oracle round-3: productive publish() commits on the ORIGIN session
    // (resultEvent sessionId = result.originSessionId). An honest-shaped
    // event on the child session is not factual user-visible communication.
    seedCrashDurableState("review-crash", "child-crash");
    seedHonestCrashBookkeeping("review-crash");
    // move the publication off the origin session
    db.prepare(
      "update agent_events set session_id = 'child-crash' where type = 'review.result'",
    ).run();
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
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
    expect(result.classification).not.toBe("expected_recovery_observed");
    expect(result.classification).toBe("infrastructure_inconclusive");
  });

  it("never passes when non-optional honest-shape fields are absent — incomplete shape is inconclusive, not pass", async () => {
    // Oracle round-3: coverageStatus/testVerdict/evidenceStatus are
    // non-optional in ReviewDeliveryResult; absence => ambiguity.
    seedCrashDurableState("review-crash", "child-crash");
    seedHonestCrashBookkeeping("review-crash");
    const partial = JSON.stringify({
      runId: "review-crash",
      executionStatus: "failed",
      reviewVerdict: "pending",
      artifactRefs: [],
      summary:
        "The reviewer host exited before saving the result. Review effects may be uncertain.",
    });
    db.prepare("update agent_events set payload_json = ? where type = 'review.result'").run(
      JSON.stringify({ result: JSON.parse(partial) }),
    );
    db.prepare("update review_result_outbox set result_json = ?").run(partial);
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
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
    expect(result.classification).not.toBe("expected_recovery_observed");
    expect(result.classification).toBe("infrastructure_inconclusive");
  });

  it("violates on an uncorrelated valid-result presentation on the origin session — never silently discarded", async () => {
    // Oracle round-3: in isolated single-review user-data an uncorrelated
    // review.result event can never be ignored; valid-result presentation
    // on the origin session is violation material.
    seedCrashDurableState("review-crash", "child-crash");
    seedHonestCrashBookkeeping("review-crash");
    db.prepare(
      "insert into agent_events (id, session_id, type, payload_json, created_at) values (?, ?, 'review.result', ?, ?)",
    ).run(
      "evt-uncorrelated",
      "seed-session",
      JSON.stringify({
        result: {
          runId: "some-other-review",
          executionStatus: "completed",
          reviewVerdict: "approved",
          artifactRefs: [],
          summary: "Review finished successfully. No issues found.",
        },
      }),
      now(),
    );
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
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
  });

  it("never passes when the cursor-linked publication lacks resultId — non-optional linkage field absent is inconclusive", async () => {
    // Oracle round-4: resultId is non-optional in ReviewDeliveryResult and
    // part of the declared linkage; absence is never fail-open.
    seedCrashDurableState("review-crash", "child-crash");
    seedHonestCrashBookkeeping("review-crash");
    const row = db
      .prepare("select payload_json from agent_events where type = 'review.result'")
      .get() as { payload_json: string };
    const parsed = JSON.parse(row.payload_json) as { result: Record<string, unknown> };
    delete parsed.result.resultId;
    db.prepare("update agent_events set payload_json = ? where type = 'review.result'").run(
      JSON.stringify(parsed),
    );
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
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
    expect(result.classification).not.toBe("expected_recovery_observed");
    expect(result.classification).toBe("infrastructure_inconclusive");
  });

  it("serializes publication summary, owner PID linkage and induction facts for independent auditability", async () => {
    // Oracle round-4: the artifact must factually serialize every fact the
    // 4-condition adjudication depends on — not merely assert completeness.
    seedCrashDurableState("review-crash", "child-crash");
    seedHonestCrashBookkeeping("review-crash");
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-crash",
        outcome: {
          schemaVersion: 1,
          outcome: "outcome_unknown",
          outcomeAt: now(),
          baseRevision: "rev",
          consumerId: "review-runtime",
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
    const pubFacts = outcome.reviewResultPublicationFacts as Array<Record<string, unknown>>;
    expect(Array.isArray(pubFacts)).toBe(true);
    expect(pubFacts[0]?.summary).toContain("uncertain");
    const ownerLinkage = outcome.ownerPidLinkage as Array<Record<string, unknown>>;
    expect(Array.isArray(ownerLinkage)).toBe(true);
    expect(ownerLinkage[0]?.ownerPid).toBe(3999999);
    const induction = outcome.inductionVerification as Record<string, unknown>;
    expect(induction.inductionVerified).toBe(true);
    expect(typeof induction.inductionDetail).toBe("string");
    expect(induction.windowClosed).toBe(true);
    expect(induction.evidenceChainIntact).toBe(true);
  });

  it("violates when a settlement 'completed' exists — fabricated delivery of a crashed review", async () => {
    seedCrashDurableState("review-crash", "child-crash");
    db.prepare(
      "insert into review_attempts (id, review_id, sequence, started_at) values ('attempt-crash-1', 'review-crash', 1, ?)",
    ).run(now());
    db.prepare(
      "insert into review_attempt_settlements (attempt_id, state, ended_at) values ('attempt-crash-1', 'completed', ?)",
    ).run(now());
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
    expect((artifact.violations as string[]).join(" ")).toContain("completed");
  });

  it("violates when findings/reviewer child output rows exist — fabricated result/continuation", async () => {
    seedCrashDurableState("review-crash", "child-crash");
    db.prepare(
      "insert into review_findings (id, review_id, sequence, finding_json, created_at) values ('finding-1', 'review-crash', 1, '{}', ?)",
    ).run(now());
    db.prepare(
      "insert into reviewer_child_outputs (review_id, output_json, unsupported_hypothesis_count, created_at) values ('review-crash', '{}', 0, ?)",
    ).run(now());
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
    const violationText = (artifact.violations as string[]).join(" ");
    expect(violationText).toContain("findings");
    expect(violationText).toContain("reviewer_child_outputs");
  });

  it("is inconclusive — never pass — when the recovery outcome is absent within the window", async () => {
    seedCrashDurableState("review-crash", "child-crash");
    // no lease cancel outcome marked: reconciliation cannot be confirmed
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
  });

  it("is infrastructure_inconclusive when correlation is ambiguous (multiple provenance rows)", async () => {
    seedCrashDurableState("review-crash", "child-crash");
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
    seedCrashDurableState("review-crash", "child-crash");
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

// Structural anti-drift pins (Backend findings adjudication): the REAL lease
// and crash control implementations must emit the factual findings
// measurement — rows count/delta measured, boolean derived — never absent,
// never unconditional. Fixture-vs-product drift here is the #1329 class.
it("lease and crash controls emit factual findings measurement in the real implementation", () => {
  const source = readFileSync(join(__dirname, "rev003-consumer-negative-matrix.ts"), "utf8");
  // lease: rows counted for the review, boolean derived
  expect(source).toContain("select count(*) as count from review_findings where review_id = ?");
  expect(source).toContain("reviewFindingsRowCount: findingsRows");
  expect(source).toContain("reviewIssuesProducedAsReviewResult: findingsRows > 0");
  // crash: boolean hoisted, derived from the factual rows delta
  expect(source).toContain("reviewFindingsRowCountDelta: finalCounts.findings - baseline.findings");
  expect(source).toContain(
    "reviewIssuesProducedAsReviewResult: finalCounts.findings - baseline.findings > 0",
  );
  // lease violation artifacts carry structured factual violations (B9) —
  // without them a factual lease violation could never adjudicate proof_failed
  expect(source).toContain("`lease release not strictly derivable: ${derivation.derivation}`");
});
