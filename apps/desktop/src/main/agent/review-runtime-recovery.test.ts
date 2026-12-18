import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp/modus-test" } }));

import { migrateDatabase } from "../db/database";
import type { KiriRuntimeEvent } from "../kiri/runtime-reverse";
import {
  insertPendingReviewRuntimeProvenance,
  markReviewRuntimeLeaseCancelOutcome,
  markReviewRuntimeReady,
  readReviewRuntimeProvenance,
} from "./review-runtime-provenance-store";
import {
  type ReviewRuntimeRecoveryDeps,
  reconcileReviewRuntimeLeases,
} from "./review-runtime-recovery";

let db: DatabaseSync;
const now = () => new Date().toISOString();

function insertReviewRun(runId: string): void {
  db.prepare(
    `insert or ignore into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
     values ('workspace-1', '/tmp/workspace', 'workspace', 0, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `insert or ignore into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
     values ('session-1', 'workspace-1', 'session', '/tmp/workspace', 'active', ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `insert into review_runs (
      id, origin_kind, origin_session_id, origin_agent_run_id, origin_message_id,
      origin_request_event_cursor, workspace_id, mode, provider_id, model_id, effort_id,
      model_selection_source, environment_profile_id, policy_snapshot_id, created_at
    ) values (?, 'agent_tool_invocation', 'session-1', 'agent-run-1', 'message-1', null,
      'workspace-1', 'review', 'provider', 'model', 'effort',
      'origin-session-user-selection', 'environment', 'policy', ?)`,
  ).run(runId, now());
}

function insertAttemptOwner(runId: string, attemptId: string, pid: number, sequence = 1): void {
  db.prepare(
    "insert into review_attempts (id, review_id, sequence, started_at) values (?, ?, ?, ?)",
  ).run(attemptId, runId, sequence, now());
  db.prepare("insert into review_context_attempt_owners (attempt_id, pid) values (?, ?)").run(
    attemptId,
    pid,
  );
}

/** A pid captured from a real process that has already exited — kill(pid, 0)
 * on some platforms answers EINVAL (not ESRCH) for out-of-range pids, which
 * the owner-absence semantics correctly treats as NOT absent. */
let reapedPid = 0;
async function deadPid(): Promise<number> {
  if (reapedPid !== 0) return reapedPid;
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  reapedPid = child.pid ?? 0;
  if (reapedPid === 0) throw new Error("could not reap a fixture pid");
  return reapedPid;
}

function seedProvenance(
  runId: string,
  options: { operationId?: string; outcome?: unknown } = {},
): string {
  const consumerId = `agent-review:${runId}`;
  insertPendingReviewRuntimeProvenance({ reviewRunId: runId, consumerId }, db);
  if (options.operationId !== undefined) {
    markReviewRuntimeReady(
      {
        reviewRunId: runId,
        operationId: options.operationId,
        artifactVersion: "artifact-version",
        artifactDigest: "a".repeat(64),
        manifestSelected: "manifest-selected",
        runtimeEventRefs: [
          { sequence: 1, type: "ensure_ready.started", createdAt: "2026-01-01T00:00:00.000Z" },
        ],
        diagnosticRefs: [],
      },
      db,
    );
  }
  if (options.outcome !== undefined) {
    markReviewRuntimeLeaseCancelOutcome(
      { reviewRunId: runId, outcome: options.outcome, runtimeEventRefs: [] },
      db,
    );
  }
  return consumerId;
}

function confirmedOutcome(consumerId: string) {
  return {
    outcome: "confirmed_cancelled" as const,
    consumerId,
    operationId: "operation-1",
    cancelIntentPersisted: true,
    stopSharedInstallation: false,
    observedCancellation: true,
    automaticCleanupReplayAllowed: false as const,
  };
}

function deps(overrides: Partial<ReviewRuntimeRecoveryDeps> = {}): ReviewRuntimeRecoveryDeps {
  return {
    cancelRuntimeConsumer: vi.fn(async (consumerId: string) => confirmedOutcome(consumerId)),
    readRuntimeEvents: vi.fn(async () => [] as KiriRuntimeEvent[]),
    getRuntimeOperation: vi.fn(async () => null),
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

describe("reconcileReviewRuntimeLeases", () => {
  it("cancels a dead owner's ready lease, persists the outcome, merges refs and is idempotent", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    const consumerId = seedProvenance("run-1", { operationId: "operation-1" });
    const cancelledEvent: KiriRuntimeEvent = {
      sequence: 7,
      type: "consumer.cancelled",
      payload: { consumerId, stopSharedInstallation: false },
      createdAt: "2026-01-01T00:00:01.000Z",
    };
    let eventVisible = false;
    const runtimeDeps = deps({
      cancelRuntimeConsumer: vi.fn(async (consumer: string) => {
        eventVisible = true;
        return confirmedOutcome(consumer);
      }),
      readRuntimeEvents: vi.fn(async () => (eventVisible ? [cancelledEvent] : [])),
    });

    const first = await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    expect(first.reconciled).toBe(1);
    expect(runtimeDeps.cancelRuntimeConsumer).toHaveBeenCalledWith(consumerId, expect.anything());
    const row = readReviewRuntimeProvenance("run-1", db);
    expect(row?.leaseCancelOutcome).toMatchObject({
      outcome: "confirmed_cancelled",
      consumerId,
    });
    // The factual consumer.cancelled ref is merged into provenance.
    expect(row?.runtimeEventRefs).toContainEqual({
      sequence: 7,
      type: "consumer.cancelled",
      createdAt: "2026-01-01T00:00:01.000Z",
    });

    // Second boot: terminal outcome — no RPC repeated, no duplicated refs.
    const secondDeps = deps();
    const second = await reconcileReviewRuntimeLeases({ db, deps: secondDeps });
    expect(second.reconciled).toBe(0);
    expect(second.skippedTerminal).toBe(1);
    expect(secondDeps.cancelRuntimeConsumer).not.toHaveBeenCalled();
    const after = readReviewRuntimeProvenance("run-1", db);
    const cancelRefs = after?.runtimeEventRefs.filter(
      (ref) => (ref as { type?: string }).type === "consumer.cancelled",
    );
    expect(cancelRefs).toHaveLength(1);
  });

  it("cancels a dead owner's pending row without operationId because ensure_ready may exist", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    const consumerId = seedProvenance("run-1");
    const runtimeDeps = deps();

    const result = await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    expect(result.reconciled).toBe(1);
    expect(runtimeDeps.cancelRuntimeConsumer).toHaveBeenCalledWith(consumerId, expect.anything());
    // No refs are invented: the events read carries nothing, so provenance
    // gains no consumer.cancelled ref.
    const row = readReviewRuntimeProvenance("run-1", db);
    expect(row?.leaseCancelOutcome).toMatchObject({ outcome: "confirmed_cancelled" });
    expect(
      row?.runtimeEventRefs.filter(
        (ref) => (ref as { type?: string }).type === "consumer.cancelled",
      ),
    ).toHaveLength(0);
  });

  it("never issues a new RPC for rows already terminal for the lease", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    seedProvenance("run-1", {
      operationId: "operation-1",
      outcome: { outcome: "outcome_unknown", stopSharedInstallation: true },
    });
    const runtimeDeps = deps();

    const result = await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    expect(result.skippedTerminal).toBe(1);
    expect(result.reconciled).toBe(0);
    expect(runtimeDeps.cancelRuntimeConsumer).not.toHaveBeenCalled();
    expect(runtimeDeps.readRuntimeEvents).not.toHaveBeenCalled();
  });

  it("retries rows with release_error at a later boot and never masks a persistent bridge failure", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    seedProvenance("run-1", {
      operationId: "operation-1",
      outcome: { outcome: "release_error", detail: "bridge offline" },
    });

    // Bridge recovered: converges to confirmed_cancelled.
    const recovered = await reconcileReviewRuntimeLeases({ db, deps: deps() });
    expect(recovered.reconciled).toBe(1);
    expect(readReviewRuntimeProvenance("run-1", db)?.leaseCancelOutcome).toMatchObject({
      outcome: "confirmed_cancelled",
    });

    // Fresh row with a still-broken bridge: outcome stays a local error.
    insertReviewRun("run-2");
    insertAttemptOwner("run-2", "attempt-2", await deadPid());
    seedProvenance("run-2", { operationId: "operation-2" });
    const broken = deps({
      cancelRuntimeConsumer: vi.fn(async () => {
        throw new Error("bridge connection refused");
      }),
    });
    const second = await reconcileReviewRuntimeLeases({ db, deps: broken });
    expect(second.failed).toBe(0);
    expect(second).toMatchObject({ reconciled: 0, retryPending: 1, residual: 1 });
    const row = readReviewRuntimeProvenance("run-2", db);
    expect(row?.leaseCancelOutcome).toMatchObject({
      outcome: "release_error",
      detail: "bridge connection refused",
    });
    // Still eligible: a later boot with the bridge healed converges.
    const healed = await reconcileReviewRuntimeLeases({ db, deps: deps() });
    expect(healed.reconciled).toBe(1);
    expect(readReviewRuntimeProvenance("run-2", db)?.leaseCancelOutcome).toMatchObject({
      outcome: "confirmed_cancelled",
    });
  });

  it("reconciles from an already-persisted consumer.cancelled without a second cancel RPC", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    const consumerId = seedProvenance("run-1", { operationId: "operation-1" });
    const cancelledEvent: KiriRuntimeEvent = {
      sequence: 9,
      type: "consumer.cancelled",
      payload: { consumerId, stopSharedInstallation: false },
      createdAt: "2026-01-01T00:00:01.000Z",
    };
    const runtimeDeps = deps({
      readRuntimeEvents: vi.fn(async () => [cancelledEvent]),
    });

    const result = await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    expect(result.reconciled).toBe(1);
    expect(runtimeDeps.cancelRuntimeConsumer).not.toHaveBeenCalled();
    const row = readReviewRuntimeProvenance("run-1", db);
    // Strictly factual derivation: no shared-stop uncertainty → confirmed.
    expect(row?.leaseCancelOutcome).toMatchObject({
      outcome: "confirmed_cancelled",
      cancelIntentPersisted: true,
      stopSharedInstallation: false,
      observedCancellation: true,
      automaticCleanupReplayAllowed: false,
    });
    expect(row?.runtimeEventRefs).toContainEqual({
      sequence: 9,
      type: "consumer.cancelled",
      createdAt: "2026-01-01T00:00:01.000Z",
    });
  });

  it("derives outcome_unknown — never promoted — when the factual event stops a shared installation", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    const consumerId = seedProvenance("run-1", { operationId: "operation-1" });
    const runtimeDeps = deps({
      readRuntimeEvents: vi.fn(async () => [
        {
          sequence: 4,
          type: "consumer.cancelled",
          payload: { consumerId, stopSharedInstallation: true },
          createdAt: "2026-01-01T00:00:01.000Z",
        } as KiriRuntimeEvent,
      ]),
    });

    await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    const row = readReviewRuntimeProvenance("run-1", db);
    expect(row?.leaseCancelOutcome).toMatchObject({
      outcome: "outcome_unknown",
      stopSharedInstallation: true,
      observedCancellation: false,
    });
    // Terminal for the lease: a later boot does not reprocess it.
    const second = await reconcileReviewRuntimeLeases({ db, deps: deps() });
    expect(second.reconciled).toBe(0);
    expect(second.skippedTerminal).toBe(1);
  });

  it("never touches a lease whose attempt owner pid is factually alive", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", process.pid);
    seedProvenance("run-1", { operationId: "operation-1" });
    const runtimeDeps = deps();

    const result = await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    expect(result.skippedOwnerAlive).toBe(1);
    expect(result.reconciled).toBe(0);
    expect(runtimeDeps.cancelRuntimeConsumer).not.toHaveBeenCalled();
    expect(readReviewRuntimeProvenance("run-1", db)?.leaseCancelOutcome).toBeNull();
  });

  it("does not depend on the durable enabled config for reconciliation", async () => {
    // No config row at all (absent/disabled/malformed equivalent): the lease
    // created while Kiri was enabled is still owed reconciliation.
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    seedProvenance("run-1", { operationId: "operation-1" });

    const result = await reconcileReviewRuntimeLeases({ db, deps: deps() });
    expect(result.reconciled).toBe(1);
  });

  it("tolerates a malformed lease outcome json in one row without aborting the scan", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    seedProvenance("run-1", { operationId: "operation-1" });
    db.prepare(
      "update agent_review_runtime_provenance set lease_cancel_outcome_json = '{malformed' where review_id = ?",
    ).run("run-1");
    insertReviewRun("run-2");
    insertAttemptOwner("run-2", "attempt-2", await deadPid());
    seedProvenance("run-2", { operationId: "operation-2" });

    const result = await reconcileReviewRuntimeLeases({ db, deps: deps() });
    expect(result.reconciled).toBe(2);
    expect(result.failed).toBe(0);
  });

  it("records events-read failure as separate local diagnostic and still cancels", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    seedProvenance("run-1", { operationId: "operation-1" });
    const runtimeDeps = deps({
      readRuntimeEvents: vi.fn(async () => {
        throw new Error("events endpoint timeout");
      }),
    });

    const result = await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    expect(result.reconciled).toBe(1);
    expect(runtimeDeps.cancelRuntimeConsumer).toHaveBeenCalled();
    const row = readReviewRuntimeProvenance("run-1", db);
    expect(row?.leaseCancelOutcome).toMatchObject({
      outcome: "confirmed_cancelled",
      eventsReadError: "events endpoint timeout",
    });
  });

  it("is bounded: residual rows stay eligible and are reported without throwing", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    seedProvenance("run-1", { operationId: "operation-1" });
    insertReviewRun("run-2");
    insertAttemptOwner("run-2", "attempt-2", await deadPid());
    seedProvenance("run-2", { operationId: "operation-2" });

    const result = await reconcileReviewRuntimeLeases({ db, deps: deps(), maxRows: 1 });
    expect(result.scanned).toBe(1);
    expect(result.residual).toBeGreaterThan(0);
    // The unreconciled row is still eligible next boot.
    const followup = await reconcileReviewRuntimeLeases({ db, deps: deps() });
    expect(followup.reconciled).toBe(1);
  });

  it("does not touch rows with no owner evidence, recording factual doubt", async () => {
    insertReviewRun("run-1");
    // Provenance exists but no attempt owner row — anomalous, never guessed.
    seedProvenance("run-1", { operationId: "operation-1" });
    const runtimeDeps = deps();

    const result = await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    expect(result.uncertainOwner).toBe(1);
    expect(result.reconciled).toBe(0);
    expect(runtimeDeps.cancelRuntimeConsumer).not.toHaveBeenCalled();
  });

  it("never persists a vacuous confirmed when the operation state leaves shared-install unresolved", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    const consumerId = seedProvenance("run-1", { operationId: "operation-1" });
    const vacuous = {
      outcome: "confirmed_cancelled" as const,
      consumerId,
      cancelIntentPersisted: false,
      stopSharedInstallation: false,
      observedCancellation: true,
      automaticCleanupReplayAllowed: false as const,
    };
    const runtimeDeps = deps({
      readRuntimeEvents: vi.fn(async () => {
        throw new Error("events endpoint timeout");
      }),
      cancelRuntimeConsumer: vi.fn(async () => vacuous),
      getRuntimeOperation: vi.fn(async () => ({ state: "cancelling" }) as never),
    });

    const result = await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    expect(result).toMatchObject({ reconciled: 0, retryPending: 1, residual: 1 });
    const row = readReviewRuntimeProvenance("run-1", db);
    // The vacuous confirmed is NOT the final fact: explicit local uncertainty.
    expect(row?.leaseCancelOutcome).toMatchObject({
      outcome: "reconciliation_uncertain",
      eventsReadError: "events endpoint timeout",
    });
    expect((row?.leaseCancelOutcome as { detail?: string }).detail).toContain("cancelling");
    // Non-terminal: a later boot retries — never frozen as false success.
    const followup = await reconcileReviewRuntimeLeases({ db, deps: deps() });
    expect(followup.reconciled).toBe(1);
    expect(readReviewRuntimeProvenance("run-1", db)?.leaseCancelOutcome).toMatchObject({
      outcome: "confirmed_cancelled",
    });
  });

  it("lets a vacuous confirmed stand when the operation state is settled", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    const consumerId = seedProvenance("run-1", { operationId: "operation-1" });
    const runtimeDeps = deps({
      readRuntimeEvents: vi.fn(async () => {
        throw new Error("events endpoint timeout");
      }),
      cancelRuntimeConsumer: vi.fn(async () => ({
        outcome: "confirmed_cancelled" as const,
        consumerId,
        cancelIntentPersisted: false,
        stopSharedInstallation: false,
        observedCancellation: true,
        automaticCleanupReplayAllowed: false as const,
      })),
      getRuntimeOperation: vi.fn(async () => ({ state: "ready" }) as never),
    });

    await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    const row = readReviewRuntimeProvenance("run-1", db);
    expect(row?.leaseCancelOutcome).toMatchObject({
      outcome: "confirmed_cancelled",
      eventsReadError: "events endpoint timeout",
    });
    // Terminal: no reprocessing later.
    const followup = await reconcileReviewRuntimeLeases({ db, deps: deps() });
    expect(followup.reconciled).toBe(0);
  });

  it("reconciles from the fact when the post-cancel re-read finds consumer.cancelled", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    const consumerId = seedProvenance("run-1", { operationId: "operation-1" });
    const cancelledEvent: KiriRuntimeEvent = {
      sequence: 11,
      type: "consumer.cancelled",
      payload: { consumerId, stopSharedInstallation: false },
      createdAt: "2026-01-01T00:00:01.000Z",
    };
    let reads = 0;
    const runtimeDeps = deps({
      readRuntimeEvents: vi.fn(async () => {
        reads += 1;
        if (reads === 1) throw new Error("events endpoint timeout");
        return [cancelledEvent];
      }),
    });

    await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    const row = readReviewRuntimeProvenance("run-1", db);
    expect(row?.leaseCancelOutcome).toMatchObject({
      outcome: "confirmed_cancelled",
      cancelIntentPersisted: true,
      eventsReadError: "events endpoint timeout",
    });
    expect(row?.runtimeEventRefs).toContainEqual({
      sequence: 11,
      type: "consumer.cancelled",
      createdAt: "2026-01-01T00:00:01.000Z",
    });
  });

  it("deduplicates refs across repeated reconciliations including the release_error path", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    const consumerId = seedProvenance("run-1", { operationId: "operation-1" });
    const cancelledEvent: KiriRuntimeEvent = {
      sequence: 7,
      type: "consumer.cancelled",
      payload: { consumerId, stopSharedInstallation: false },
      createdAt: "2026-01-01T00:00:01.000Z",
    };
    // First boot: cancel fails (release_error) but the post-failure events
    // read already shows nothing — outcome is a local error, no refs merged.
    const broken = deps({
      cancelRuntimeConsumer: vi.fn(async () => {
        throw new Error("bridge offline");
      }),
    });
    await reconcileReviewRuntimeLeases({ db, deps: broken });
    expect(readReviewRuntimeProvenance("run-1", db)?.leaseCancelOutcome).toMatchObject({
      outcome: "release_error",
    });
    // Later boots: cancellation converges and the factual ref merges — once.
    const healed = deps({ readRuntimeEvents: vi.fn(async () => [cancelledEvent]) });
    await reconcileReviewRuntimeLeases({ db, deps: healed });
    await reconcileReviewRuntimeLeases({ db, deps: healed });
    const row = readReviewRuntimeProvenance("run-1", db);
    const cancelRefs = row?.runtimeEventRefs.filter(
      (ref) => (ref as { type?: string }).type === "consumer.cancelled",
    );
    expect(cancelRefs).toHaveLength(1);
  });

  it("fail-closed: never accepts vacuous confirmed when getOperation is null or state unknown", async () => {
    for (const [label, operation] of [
      ["nullop", null],
      ["unknownstate", { state: "outcome_unknown-ish-future-state" }],
      // Exact central regression case: a future refactor must never whitelist
      // outcome_unknown — the shared-install dimension is by definition
      // unresolved there.
      ["outcomeunknown", { state: "outcome_unknown" }],
    ] as const) {
      insertReviewRun(`run-${label}`);
      insertAttemptOwner(`run-${label}`, `attempt-${label}`, await deadPid());
      const consumerId = seedProvenance(`run-${label}`, { operationId: `op-${label}` });
      const runtimeDeps = deps({
        readRuntimeEvents: vi.fn(async () => {
          throw new Error("events endpoint timeout");
        }),
        cancelRuntimeConsumer: vi.fn(async () => ({
          outcome: "confirmed_cancelled" as const,
          consumerId,
          cancelIntentPersisted: false,
          stopSharedInstallation: false,
          observedCancellation: true,
          automaticCleanupReplayAllowed: false as const,
        })),
        getRuntimeOperation: vi.fn(async () => operation as never),
      });

      await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
      expect(readReviewRuntimeProvenance(`run-${label}`, db)?.leaseCancelOutcome).toMatchObject({
        outcome: "reconciliation_uncertain",
      });
    }
  });

  it("does not touch the lease when ANY one of multiple owners is factually alive", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    insertAttemptOwner("run-1", "attempt-2", process.pid, 2);
    seedProvenance("run-1", { operationId: "operation-1" });
    const runtimeDeps = deps();

    const result = await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps });
    expect(result.skippedOwnerAlive).toBe(1);
    expect(runtimeDeps.cancelRuntimeConsumer).not.toHaveBeenCalled();
    // All owners dead → reconciles normally.
    db.prepare("update review_context_attempt_owners set pid = ? where pid = ?").run(
      await deadPid(),
      process.pid,
    );
    const followup = await reconcileReviewRuntimeLeases({ db, deps: deps() });
    expect(followup.reconciled).toBe(1);
  });

  it("propagates the scan deadline and never exceeds it even with slow RPCs", async () => {
    insertReviewRun("run-1");
    insertAttemptOwner("run-1", "attempt-1", await deadPid());
    seedProvenance("run-1", { operationId: "operation-1" });
    const startedAt = Date.now();
    const seenSignals: (AbortSignal | undefined)[] = [];
    const deadlineMs = 400;
    const runtimeDeps = deps({
      cancelRuntimeConsumer: vi.fn(async (consumerId: string, signal?: AbortSignal) => {
        seenSignals.push(signal);
        // Slow RPC honoring the abort signal like a real HTTP call: without
        // deadline-budget propagation this would drag the scan to 2s; with
        // it, the signal fires at the scan deadline (~400ms).
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 2_000);
          signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          });
        });
        return confirmedOutcome(consumerId);
      }),
    });

    const result = await reconcileReviewRuntimeLeases({ db, deps: runtimeDeps, deadlineMs });
    const elapsed = Date.now() - startedAt;
    // Dynamic proof of budget propagation: the abort fired near the scan
    // deadline (400ms) rather than the full 2s RPC duration — the signal is
    // bounded by the remaining scan budget, not only the per-RPC timeout.
    expect(elapsed).toBeLessThan(1_500);
    expect(elapsed).toBeGreaterThanOrEqual(deadlineMs - 100);
    expect(seenSignals[0]).toBeDefined();
    // The aborted cancel is persisted as release_error — eligible next boot.
    expect(result.failed + result.reconciled + result.retryPending).toBeGreaterThan(0);
    void result;
  });

  it("records auditable anomalies with reviewId/kind/detail for uncertainty", async () => {
    insertReviewRun("run-no-owner");
    seedProvenance("run-no-owner", { operationId: "operation-x" });

    const result = await reconcileReviewRuntimeLeases({ db, deps: deps() });
    expect(result.uncertainOwner).toBe(1);
    expect(result.anomalies).toContainEqual(
      expect.objectContaining({
        reviewId: "run-no-owner",
        kind: "uncertain_owner",
      }),
    );
  });
});

it.each([199, 200, 201, 1000])("reaches an orphan after %i terminal rows", async (count) => {
  const rpc = deps();
  for (let i = 1; i <= count; i++) {
    const review = "terminal-" + i;
    insertReviewRun(review);
    seedProvenance(review, { outcome: confirmedOutcome("agent-review:" + review) });
  }
  insertReviewRun("tail");
  insertAttemptOwner("tail", "tail-1", await deadPid());
  seedProvenance("tail", { operationId: "operation-1" });
  const boots = [];
  for (let i = 0; i < 3; i++) {
    const r = await reconcileReviewRuntimeLeases({ db, deps: rpc });
    boots.push({
      scanned: r.scanned,
      skipped: r.skippedTerminal,
      residual: r.residual,
      settled: r.reconciled,
    });
  }
  expect(boots[0]).toEqual({ scanned: 1, skipped: count, residual: 0, settled: 1 });
  expect(rpc.cancelRuntimeConsumer).toHaveBeenCalledTimes(1);
});

it("rotates the cursor past live owners even with the same one-row budget", async () => {
  for (const id of ["a-live", "b-tail"]) {
    insertReviewRun(id);
    insertAttemptOwner(id, id + "-attempt", id === "a-live" ? process.pid : await deadPid());
    seedProvenance(id, { operationId: "op-" + id });
  }
  const rpc = deps();
  const scan = () => reconcileReviewRuntimeLeases({ db, deps: rpc, maxRows: 1 });
  expect(await scan()).toMatchObject({ skippedOwnerAlive: 1, residual: 1 });
  expect(await scan()).toMatchObject({ reconciled: 1 });
  expect(await scan()).toMatchObject({ skippedOwnerAlive: 1, residual: 0 });
  expect(rpc.cancelRuntimeConsumer).toHaveBeenCalledTimes(1);
  expect(vi.mocked(rpc.cancelRuntimeConsumer).mock.calls[0]?.[0]).toBe("agent-review:b-tail");
});

it("does not adopt later reviews while the first page awaits the runtime", async () => {
  const pid = await deadPid();
  const add = (id: string) => {
    insertReviewRun(id);
    insertAttemptOwner(id, `${id}-attempt`, pid);
    seedProvenance(id, { operationId: `op-${id}` });
  };
  add("before");
  const rpc = deps({
    cancelRuntimeConsumer: vi.fn(async (consumerId: string) => {
      if (consumerId === "agent-review:before") add("later");
      return confirmedOutcome(consumerId);
    }),
  });
  expect(await reconcileReviewRuntimeLeases({ db, deps: rpc, pageSize: 1 })).toMatchObject({
    scanned: 1,
    reconciled: 1,
  });
  expect(rpc.cancelRuntimeConsumer).toHaveBeenCalledTimes(1);
  expect(readReviewRuntimeProvenance("later", db)?.leaseCancelOutcome).toBeNull();
});
