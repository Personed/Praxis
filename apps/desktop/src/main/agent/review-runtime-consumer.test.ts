import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp/modus-test" } }));

import { migrateDatabase } from "../db/database";
import type { KiriRuntimeEvent } from "../kiri/runtime-reverse";
import { readReviewRuntimeConfig, writeReviewRuntimeConfig } from "./review-runtime-config";
import {
  acquireReviewRuntimeLease,
  type ReviewRuntimeGateDeps,
  reviewRuntimeGateEnabled,
} from "./review-runtime-consumer";
import { readReviewRuntimeProvenance } from "./review-runtime-provenance-store";

let db: DatabaseSync;

function insertReviewRun(runId: string): void {
  const now = new Date().toISOString();
  db.prepare(
    `insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
     values ('workspace-1', '/tmp/workspace', 'workspace', 0, ?, ?)`,
  ).run(now, now);
  db.prepare(
    `insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
     values ('session-1', 'workspace-1', 'session', '/tmp/workspace', 'active', ?, ?)`,
  ).run(now, now);
  db.prepare(
    `insert into review_runs (
      id, origin_kind, origin_session_id, origin_agent_run_id, origin_message_id,
      origin_request_event_cursor, workspace_id, mode, provider_id, model_id, effort_id,
      model_selection_source, environment_profile_id, policy_snapshot_id, created_at
    ) values (?, 'agent_tool_invocation', 'session-1', 'agent-run-1', 'message-1', null,
      'workspace-1', 'review', 'provider', 'model', 'effort',
      'origin-session-user-selection', 'environment', 'policy', ?)`,
  ).run(runId, now);
}

function readyOperation(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    operationId: "operation-1",
    contractRevision: "rev004-runtime",
    installationId: "praxis-kiri-runtime",
    compatibleProfileKey: "linux-x64/reviewer-profile-v1",
    platform: "linux-x64",
    ownership: "managed",
    state: "ready",
    stage: "verify_capabilities",
    artifactVersion: "artifact-version",
    artifactDigest: "a".repeat(64),
    manifestSelected: "manifest-selected",
    checkpointId: "checkpoint",
    eventSequence: 2,
    diagnosticRefs: [{ kind: "diagnostic" }],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function admissionEvents(consumerId: string, requestId: string) {
  return [
    {
      sequence: 1,
      type: "ensure_ready.started",
      payload: { consumerId, requestId },
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ];
}

function deps(overrides: Partial<ReviewRuntimeGateDeps> = {}): ReviewRuntimeGateDeps {
  return {
    readConfig: vi.fn(() => ({
      enabled: true,
      compatibleProfileKey: "linux-x64/reviewer-profile-v1" as const,
    })),
    waitForRuntime: vi.fn(async () =>
      readyOperation({ consumerId: "original-other-consumer" }),
    ) as never,
    cancelRuntimeConsumer: vi.fn(async () => ({ outcome: "confirmed_cancelled" })) as never,
    readRuntimeEvents: vi.fn(async () => [] as KiriRuntimeEvent[]),
    ...overrides,
  };
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  migrateDatabase(db);
});

afterEach(() => {
  db.close();
});

describe("review runtime consumer gate", () => {
  it("is disabled by default when no setting row exists", () => {
    expect(readReviewRuntimeConfig(db)).toEqual({
      enabled: false,
      compatibleProfileKey: "linux-x64/reviewer-profile-v1",
    });
    expect(reviewRuntimeGateEnabled(db)).toBe(false);
  });

  it("persists pending provenance before any RuntimeManager mutation and marks ready factually", async () => {
    insertReviewRun("run-1");
    const order: string[] = [];
    const runtimeDeps = deps();
    runtimeDeps.waitForRuntime = vi.fn(async (input: { consumerId: string; requestId: string }) => {
      const pending = readReviewRuntimeProvenance("run-1", db);
      if (pending?.consumerId === input.consumerId && pending.operationId === null) {
        order.push("pending-before-wait");
      }
      order.push("waitForRuntime");
      return readyOperation({ consumerId: "original-other-consumer" });
    }) as never;
    const consumerId = "agent-review:run-1";
    const requestId = "agent-review-ready:run-1";
    runtimeDeps.readRuntimeEvents = vi.fn(async () => admissionEvents(consumerId, requestId));

    const gate = await acquireReviewRuntimeLease({ reviewRunId: "run-1", db, deps: runtimeDeps });
    expect(gate.status).toBe("leased");
    expect(order).toEqual(["pending-before-wait", "waitForRuntime"]);

    const provenance = readReviewRuntimeProvenance("run-1", db);
    expect(provenance).toMatchObject({
      reviewId: "run-1",
      consumerId,
      operationId: "operation-1",
      artifactVersion: "artifact-version",
      artifactDigest: "a".repeat(64),
      manifestSelected: "manifest-selected",
      runtimeReadyObservedBeforeReviewStart: true,
      localExecutionFallbackObserved: false,
      preparationFailureKind: null,
    });
    expect(provenance?.runtimeEventRefs).toEqual([
      expect.objectContaining({ sequence: 1, type: "ensure_ready.started" }),
    ]);
    expect(provenance?.diagnosticRefs).toEqual([{ kind: "diagnostic" }]);
    // The joinable operation keeps its original top-level consumer: admission is
    // proven by the event journal, not by top-level equality.
    expect(runtimeDeps.waitForRuntime).toHaveBeenCalledWith(
      expect.objectContaining({ consumerId, requestId, installationId: "praxis-kiri-runtime" }),
      undefined,
    );
  });

  it("releases the lease factually and persists outcome plus cancellation event refs", async () => {
    insertReviewRun("run-2");
    const consumerId = "agent-review:run-2";
    const requestId = "agent-review-ready:run-2";
    const runtimeDeps = deps({
      readRuntimeEvents: vi
        .fn()
        .mockResolvedValueOnce(admissionEvents(consumerId, requestId))
        .mockResolvedValueOnce([
          ...admissionEvents(consumerId, requestId),
          {
            sequence: 2,
            type: "consumer.cancelled",
            payload: { consumerId },
            createdAt: "2026-01-01T00:00:01.000Z",
          },
        ]),
    });
    const gate = await acquireReviewRuntimeLease({ reviewRunId: "run-2", db, deps: runtimeDeps });
    expect(gate.status).toBe("leased");
    if (gate.status !== "leased") throw new Error("unreachable");
    await gate.lease.release();

    expect(runtimeDeps.cancelRuntimeConsumer).toHaveBeenCalledWith(consumerId);
    const provenance = readReviewRuntimeProvenance("run-2", db);
    expect(provenance?.leaseCancelOutcome).toMatchObject({ outcome: "confirmed_cancelled" });
    expect(provenance?.runtimeEventRefs).toEqual([
      expect.objectContaining({ sequence: 1, type: "ensure_ready.started" }),
      expect.objectContaining({ sequence: 2, type: "consumer.cancelled" }),
    ]);
  });

  it("fails closed when readiness never reaches a ready operation", async () => {
    insertReviewRun("run-3");
    const runtimeDeps = deps({
      waitForRuntime: vi.fn(async () =>
        readyOperation({ state: "failed", stage: "prepare" }),
      ) as never,
    });
    const gate = await acquireReviewRuntimeLease({ reviewRunId: "run-3", db, deps: runtimeDeps });
    expect(gate.status).toBe("preparation_failed");
    if (gate.status !== "preparation_failed") throw new Error("unreachable");
    expect(gate.failure.kind).toBe("runtime_readiness_not_ready");
    const provenance = readReviewRuntimeProvenance("run-3", db);
    expect(provenance?.preparationFailureKind).toBe("runtime_readiness_not_ready");
    expect(provenance?.runtimeReadyObservedBeforeReviewStart).toBe(false);
    // The wait already issued ensure_ready: the lease is cancelled best-effort
    // and the outcome persisted instead of leaking the consumer.
    expect(runtimeDeps.cancelRuntimeConsumer).toHaveBeenCalledWith("agent-review:run-3");
    expect(provenance?.leaseCancelOutcome).toMatchObject({ outcome: "confirmed_cancelled" });
  });

  it("fails closed when the runtime bridge is unavailable", async () => {
    insertReviewRun("run-4");
    const runtimeDeps = deps({
      waitForRuntime: vi.fn(async () => {
        throw new Error("bridge unavailable");
      }),
    });
    const gate = await acquireReviewRuntimeLease({ reviewRunId: "run-4", db, deps: runtimeDeps });
    expect(gate.status).toBe("preparation_failed");
    if (gate.status !== "preparation_failed") throw new Error("unreachable");
    expect(gate.failure.kind).toBe("runtime_readiness_unavailable");
    expect(readReviewRuntimeProvenance("run-4", db)?.preparationFailureKind).toBe(
      "runtime_readiness_unavailable",
    );
  });

  it("fails closed when no admission event carries the exact consumer/request", async () => {
    insertReviewRun("run-5");
    const runtimeDeps = deps({
      readRuntimeEvents: vi.fn(async () => [
        {
          sequence: 1,
          type: "ensure_ready.started",
          payload: { consumerId: "someone-else", requestId: "other-request" },
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ]),
    });
    const gate = await acquireReviewRuntimeLease({ reviewRunId: "run-5", db, deps: runtimeDeps });
    expect(gate.status).toBe("preparation_failed");
    if (gate.status !== "preparation_failed") throw new Error("unreachable");
    expect(gate.failure.kind).toBe("runtime_admission_event_missing");
    expect(readReviewRuntimeProvenance("run-5", db)?.preparationFailureKind).toBe(
      "runtime_admission_event_missing",
    );
  });

  it("cancels the lease best-effort when ready persistence fails after admission", async () => {
    insertReviewRun("run-7");
    const consumerId = "agent-review:run-7";
    const requestId = "agent-review-ready:run-7";
    const runtimeDeps = deps();
    runtimeDeps.readRuntimeEvents = vi.fn(async () => admissionEvents(consumerId, requestId));
    // Force the post-admission ready persistence to fail: the pending insert
    // already happened (operation_id null), so a trigger on the operation_id
    // update only fires at markReviewRuntimeReady time.
    db.exec(`create trigger fail_ready_persistence before update of operation_id
      on agent_review_runtime_provenance begin select raise(fail, 'provenance unwritable'); end;`);

    const gate = await acquireReviewRuntimeLease({ reviewRunId: "run-7", db, deps: runtimeDeps });

    expect(gate.status).toBe("preparation_failed");
    if (gate.status !== "preparation_failed") throw new Error("unreachable");
    expect(gate.failure.kind).toBe("runtime_provenance_unwritable");
    // The lease existed in the RuntimeManager at that point: it is cancelled
    // best-effort inside the acquire instead of leaking, with outcome persisted.
    expect(runtimeDeps.cancelRuntimeConsumer).toHaveBeenCalledWith(consumerId);
    db.exec("drop trigger fail_ready_persistence");
    const provenance = readReviewRuntimeProvenance("run-7", db);
    expect(provenance?.runtimeReadyObservedBeforeReviewStart).toBe(false);
    expect(provenance?.leaseCancelOutcome).toMatchObject({ outcome: "confirmed_cancelled" });
  });

  it("fails closed when operation facts diverge from the configured input fact", async () => {
    insertReviewRun("run-6");
    const runtimeDeps = deps({
      waitForRuntime: vi.fn(async () =>
        readyOperation({ ownership: "external_compatible" }),
      ) as never,
    });
    const gate = await acquireReviewRuntimeLease({ reviewRunId: "run-6", db, deps: runtimeDeps });
    expect(gate.status).toBe("preparation_failed");
    if (gate.status !== "preparation_failed") throw new Error("unreachable");
    expect(gate.failure.kind).toBe("runtime_readiness_fact_mismatch");
  });
});

describe("review runtime config", () => {
  it("roundtrips a strict enabled config through app_settings", () => {
    writeReviewRuntimeConfig(
      { enabled: true, compatibleProfileKey: "linux-x64/reviewer-profile-v1" },
      db,
    );
    expect(readReviewRuntimeConfig(db)).toEqual({
      enabled: true,
      compatibleProfileKey: "linux-x64/reviewer-profile-v1",
    });
    expect(reviewRuntimeGateEnabled(db)).toBe(true);
  });

  it("rejects non-strict or invalid config writes", () => {
    for (const invalid of [
      { enabled: "yes", compatibleProfileKey: "linux-x64/reviewer-profile-v1" },
      { enabled: true, compatibleProfileKey: "other-profile" },
      { enabled: true, compatibleProfileKey: "linux-x64/reviewer-profile-v1", extra: true },
      { enabled: true },
      "enabled",
      null,
    ]) {
      expect(() => writeReviewRuntimeConfig(invalid, db)).toThrow();
    }
    expect(readReviewRuntimeConfig(db).enabled).toBe(false);
  });

  it("fails closed on a malformed persisted row", () => {
    db.prepare(
      "insert into app_settings (key, value, updated_at) values ('reviewRuntimeConfig', ?, ?)",
    ).run("not json", new Date().toISOString());
    expect(() => readReviewRuntimeConfig(db)).toThrow(/valid JSON/);
  });
});
