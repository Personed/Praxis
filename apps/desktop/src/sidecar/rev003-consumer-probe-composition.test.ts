import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp/modus-test" } }));

import {
  insertPendingReviewRuntimeProvenance,
  markReviewRuntimeLeaseCancelOutcome,
  markReviewRuntimeReady,
  readReviewRuntimeProvenance,
} from "../main/agent/review-runtime-provenance-store";
import { migrateDatabase } from "../main/db/database";
import type { KiriRuntimeEvent } from "../main/kiri/runtime-reverse";
import {
  deriveLeaseReleaseObservation,
  runConsumerPositiveComposition,
} from "./rev003-consumer-probe-composition";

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
  const dir = mkdtempSync(join(tmpdir(), "consumer-probe-composition-"));
  dirs.push(dir);
  return join(dir, "raw");
}

function seedTerminalExecution(reviewId: string, childSessionId: string): void {
  const startedAt = "2026-01-01T00:00:02.000Z";
  db.prepare(
    `insert or ignore into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
     values ('seed-workspace', '/tmp/ws', 'ws', 0, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `insert or ignore into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
     values ('seed-session', 'seed-workspace', 'origin', '/tmp/ws', 'active', ?, ?)`,
  ).run(now(), now());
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
  // The factual post-gate dispatch fact: first agent_runs row of the child.
  db.prepare(
    "insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at) values (?, ?, ?, 'p', 'completed', ?)",
  ).run(`run-${reviewId}`, childSessionId, "user-message-1", startedAt);
  db.prepare(
    "insert into review_attempts (id, review_id, sequence, started_at) values (?, ?, 1, ?)",
  ).run(`attempt-${reviewId}-1`, reviewId, startedAt);
  db.prepare(
    "insert into review_attempt_settlements (attempt_id, state, ended_at) values (?, 'completed', '2026-01-01T00:00:05.000Z')",
  ).run(`attempt-${reviewId}-1`);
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
  markReviewRuntimeLeaseCancelOutcome(
    {
      reviewRunId: reviewId,
      outcome: {
        outcome: "confirmed_cancelled",
        consumerId: `agent-review:${reviewId}`,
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
}

function invokeMock(calls: Array<{ channel: string }>) {
  return vi.fn(async (input: { channel: string }) => {
    calls.push({ channel: input.channel });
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

function diagnosticsMock() {
  return vi.fn(async (_operationId: string, directory: string) => {
    const path = join(directory, "diagnostics.json");
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, operationId: _operationId }));
    return { path, externalSharing: false as const };
  });
}

const readyEvent: KiriRuntimeEvent = {
  sequence: 3,
  type: "operation.ready",
  payload: { capabilities: {} },
  createdAt: "2026-01-01T00:00:01.000Z",
};

describe("consumer positive composition", () => {
  it("completes the positive path and exports factual artifacts with correlated trace", async () => {
    seedTerminalExecution("review-1", "child-1");
    const calls: Array<{ channel: string }> = [];
    const rootDir = artifactRoot();
    const result = await runConsumerPositiveComposition({
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: rootDir,
      db,
      invoke: invokeMock(calls) as never,
      readEvents: vi.fn(async () => [readyEvent]) as never,
      exportDiagnostics: diagnosticsMock() as never,
    });

    expect(result.classification).toBe("positive_composition_completed");
    expect(result.reviewId).toBe("review-1");
    expect(result.operationId).toBe("operation-1");
    expect(result.consumerId).toBe("agent-review:review-1");

    // Every productive mutation crossed the real transport channels — no
    // direct internal calls, no SQL for config/start.
    expect(calls.map((call) => call.channel)).toEqual([
      "model:upsert-custom-provider",
      "model:set-default",
      "review:set-runtime-config",
      "review:get-runtime-config",
      "review:start",
    ]);

    const root = result.artifactPaths["consumer-review-trace.json"];
    const trace = JSON.parse(readFileSync(root as string).toString("utf8"));
    // Canonical validator shape: schemaVersion 1, events[] sequential with
    // monotonic timestamps and correlated payloads.
    expect(trace.schemaVersion).toBe(1);
    expect(trace.kind).toBe("rev003-consumer-review-trace");
    expect(trace.events).toHaveLength(3);
    expect(trace.events.map((event: { type: string }) => event.type)).toEqual([
      "runtime_ready_observed",
      "review_start_requested",
      "review_finished",
    ]);
    expect(trace.events.map((event: { sequence: number }) => event.sequence)).toEqual([1, 2, 3]);
    expect(trace.events[0].createdAt).toBe("2026-01-01T00:00:01.000Z");
    expect(trace.events[0].payload).toMatchObject({
      operationId: "operation-1",
      consumerId: "agent-review:review-1",
      source: "runtime_manager_event:operation.ready",
    });
    expect(trace.events[1].createdAt).toBe("2026-01-01T00:00:02.000Z");
    expect(trace.events[1].payload).toMatchObject({
      reviewId: "review-1",
      operationId: "operation-1",
      consumerId: "agent-review:review-1",
      surface: "product_ipc",
      source: "agent_runs.first_row_of_child_session_post_gate",
    });
    expect(trace.events[2].createdAt).toBe("2026-01-01T00:00:05.000Z");
    expect(trace.events[2].payload).toMatchObject({
      reviewId: "review-1",
      state: "completed",
      source: "review_attempt_settlements.ended_at",
    });
    expect(trace.causalOrderingValid).toBe(true);

    // Canonical transcript shape.
    const transcript = JSON.parse(
      readFileSync(result.artifactPaths["controlled-model-transcript.json"] as string).toString(
        "utf8",
      ),
    );
    expect(transcript).toMatchObject({
      schemaVersion: 1,
      kind: "rev003-controlled-model-transcript",
      deterministic: true,
      modelIdentity: "rev003-controlled-probe/controlled-review",
    });

    // Canonical provenance export: flattened canonical fields + strict
    // derivation, raw row preserved alongside.
    const exportArtifact = JSON.parse(
      readFileSync(result.artifactPaths["consumer-provenance-export.json"] as string).toString(
        "utf8",
      ),
    );
    expect(exportArtifact).toMatchObject({
      schemaVersion: 1,
      kind: "rev003-consumer-provenance-export",
      reviewId: "review-1",
      consumerId: "agent-review:review-1",
      operationId: "operation-1",
      leaseCancelOutcome: "release_observed",
    });
    expect(exportArtifact.rawLeaseCancelOutcome).toMatchObject({
      outcome: "confirmed_cancelled",
      cancelIntentPersisted: true,
    });
    expect(exportArtifact.rawProvenanceRow).toEqual(
      JSON.parse(JSON.stringify(readReviewRuntimeProvenance("review-1", db))),
    );

    // Factual measurement at execution: sha256/sizeBytes measured for every
    // written artifact.
    expect(result.artifactMeasurements).toBeDefined();
    for (const [name, measurement] of Object.entries(result.artifactMeasurements ?? {})) {
      expect(measurement.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(measurement.sizeBytes).toBeGreaterThan(0);
      expect(measurement.measuredAtExecution).toBe(true);
      expect(result.artifactPaths[name]).toBeDefined();
    }
    // Regression: diagnostics is measured and coverage is complete over
    // EVERY exported artifact path — partial coverage would be dishonest.
    expect(result.artifactMeasurements?.["runtime-diagnostics"]).toBeDefined();
    expect(result.measurementCoverageComplete).toBe(true);
    for (const name of Object.keys(result.artifactPaths)) {
      expect(result.artifactMeasurements?.[name]).toBeDefined();
    }

    // Lease release strictly derived from the factual confirmed outcome.
    const lease = JSON.parse(
      readFileSync(result.artifactPaths["lease-release-observation.json"] as string).toString(
        "utf8",
      ),
    );
    expect(lease.leaseCancelOutcome).toBe("release_observed");
    expect(lease.rawOutcome).toMatchObject({
      outcome: "confirmed_cancelled",
      cancelIntentPersisted: true,
    });

    // Transcript + boundary facts present; all paths contained in root.
    for (const path of Object.values(result.artifactPaths)) {
      expect(path).toContain("consumer-probe-composition-");
    }
    expect(result.artifactPaths["controlled-model-transcript.json"]).toBeDefined();
    const boundary = JSON.parse(
      readFileSync(result.artifactPaths["boundary-facts.json"] as string).toString("utf8"),
    );
    expect(boundary.transport.surface).toBe("product_ipc");
    expect(boundary.isolation.userDataIsolationRequired).toBe(true);
    expect(boundary.isolation.durableMutations).toContain("review:set-runtime-config");
    // Never secrets in artifacts.
    expect(JSON.stringify(boundary)).not.toContain("token");
  });

  it("classifies timeout honestly as infrastructure_inconclusive without fallback", async () => {
    seedTerminalExecution("review-1", "child-1");
    db.prepare("delete from review_attempt_settlements").run();
    const calls: Array<{ channel: string }> = [];
    const result = await runConsumerPositiveComposition({
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: artifactRoot(),
      timeoutMs: 300,
      db,
      invoke: invokeMock(calls) as never,
      readEvents: vi.fn(async () => [readyEvent]) as never,
    });
    expect(result.classification).toBe("infrastructure_inconclusive");
    expect(result.error).toContain("within 300ms");
    // No trace artifact is fabricated on timeout.
    expect(result.artifactPaths["consumer-review-trace.json"]).toBeUndefined();
  });

  it("derives release_observed strictly and never rewrites uncertain outcomes", () => {
    expect(
      deriveLeaseReleaseObservation({
        outcome: "confirmed_cancelled",
        cancelIntentPersisted: true,
      }).leaseCancelOutcome,
    ).toBe("release_observed");
    for (const outcome of [
      { outcome: "outcome_unknown", cancelIntentPersisted: true },
      { outcome: "confirmed_cancelled", cancelIntentPersisted: false },
      { outcome: "release_error" },
      null,
      "malformed",
    ]) {
      const derived = deriveLeaseReleaseObservation(outcome);
      expect(derived.leaseCancelOutcome).toBe("not_derivable");
      expect(derived.derivation.length).toBeGreaterThan(0);
    }
  });

  it("keeps direct SQL writes exclusively inside the delimited fixture setup", () => {
    const source = readFileSync(join(__dirname, "rev003-consumer-probe-composition.ts"), "utf8");
    // Extract function bodies crudely: the only mutating SQL must live in
    // insertFixtureOrigin / createControlledGitWorkspace.
    const withoutFixture = source
      .replace(/\/\*\* FIXTURE SETUP ONLY[\s\S]*?\n}\n/, "")
      .replace(/\/\*\* Create a real git workspace[\s\S]*?\n}\n/, "");
    expect(withoutFixture).not.toMatch(/insert into workspaces/);
    expect(withoutFixture).not.toMatch(/insert into agent_sessions/);
    expect(withoutFixture).not.toMatch(/\.prepare\(`?\s*insert/i);
    expect(withoutFixture).not.toMatch(/\.prepare\(`?\s*update/i);
    // Fixture setup itself is clearly delimited and documented.
    expect(source).toContain("FIXTURE SETUP ONLY");
  });

  it("never emits proof_pass or canonical evidence vocabulary anywhere", async () => {
    seedTerminalExecution("review-1", "child-1");
    const calls: Array<{ channel: string }> = [];
    const root = artifactRoot();
    const result = await runConsumerPositiveComposition({
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: root,
      db,
      invoke: invokeMock(calls) as never,
      readEvents: vi.fn(async () => [readyEvent]) as never,
    });
    expect(result.classification).not.toBe("proof_pass");
    for (const path of Object.values(result.artifactPaths)) {
      if (!path.endsWith(".json")) continue;
      const content = readFileSync(path, "utf8");
      expect(content).not.toContain("proof_pass");
    }
  });

  it("does not complete when the final settlement state is failed or cancelled", async () => {
    for (const state of ["failed", "cancelled"]) {
      seedTerminalExecution(`review-${state}`, `child-${state}`);
      db.prepare("update review_attempt_settlements set state = ?").run(state);
      const calls: Array<{ channel: string }> = [];
      const invoke = vi.fn(async (input: { channel: string }) => {
        calls.push({ channel: input.channel });
        if (input.channel === "review:start") {
          return {
            value: {
              status: "admitted",
              reviewId: `review-${state}`,
              childSessionId: `child-${state}`,
              contextSnapshotId: "ctx-1",
            },
            transport: "test",
          };
        }
        return { value: undefined, transport: "test" };
      });
      const result = await runConsumerPositiveComposition({
        rpcPort: 1,
        rpcToken: "token",
        artifactRoot: artifactRoot(),
        db,
        invoke: invoke as never,
        readEvents: vi.fn(async () => [readyEvent]) as never,
        exportDiagnostics: vi.fn(async () => ({
          path: "x",
          externalSharing: false as const,
        })) as never,
      });
      expect(result.classification).toBe("composition_error");
      expect(result.error).toContain(state);
      expect(result.classification).not.toBe("positive_composition_completed");
    }
  });

  it("does not stop at an intermediate retry settlement — only the final attempt concludes", async () => {
    seedTerminalExecution("review-1", "child-1");
    // A retry attempt starts AFTER the intermediate settlement: the review is
    // not terminal until the final attempt settles.
    db.prepare("delete from review_attempt_settlements").run();
    db.prepare(
      "insert into review_attempt_settlements (attempt_id, state, ended_at) values ('attempt-review-1-1', 'failed', '2026-01-01T00:00:04.000Z')",
    ).run();
    db.prepare(
      "insert into review_attempts (id, review_id, sequence, started_at) values ('attempt-review-1-2', 'review-1', 2, '2026-01-01T00:00:04.500Z')",
    ).run();
    const calls: Array<{ channel: string }> = [];
    const result = await runConsumerPositiveComposition({
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: artifactRoot(),
      timeoutMs: 400,
      db,
      invoke: invokeMock(calls) as never,
      readEvents: vi.fn(async () => [readyEvent]) as never,
    });
    // Final attempt unsettled → no conclusion at all (timeout, honest).
    expect(result.classification).toBe("infrastructure_inconclusive");

    // Once the FINAL attempt settles completed, the composition concludes.
    db.prepare(
      "insert into review_attempt_settlements (attempt_id, state, ended_at) values ('attempt-review-1-2', 'completed', '2026-01-01T00:00:06.000Z')",
    ).run();
    const calls2: Array<{ channel: string }> = [];
    const completed = await runConsumerPositiveComposition({
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: artifactRoot(),
      db,
      invoke: invokeMock(calls2) as never,
      readEvents: vi.fn(async () => [readyEvent]) as never,
      exportDiagnostics: diagnosticsMock() as never,
    });
    expect(completed.classification).toBe("positive_composition_completed");
    expect((completed.trace as { events: Array<{ createdAt: string }> }).events[2]?.createdAt).toBe(
      "2026-01-01T00:00:06.000Z",
    );
  });

  it("does not complete when the operation.ready fact is missing", async () => {
    seedTerminalExecution("review-1", "child-1");
    const calls: Array<{ channel: string }> = [];
    const noReady = await runConsumerPositiveComposition({
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: artifactRoot(),
      db,
      invoke: invokeMock(calls) as never,
      readEvents: vi.fn(async () => []) as never,
      exportDiagnostics: vi.fn(async () => ({
        path: "x",
        externalSharing: false as const,
      })) as never,
    });
    expect(noReady.classification).toBe("composition_error");
    expect(noReady.error).toContain("runtime_ready_observed");
  });

  it("never rewrites outcome_unknown and does not complete without strict lease release", async () => {
    seedTerminalExecution("review-1", "child-1");
    markReviewRuntimeLeaseCancelOutcome(
      {
        reviewRunId: "review-1",
        outcome: {
          outcome: "outcome_unknown",
          consumerId: "agent-review:review-1",
          operationId: "operation-1",
          cancelIntentPersisted: true,
          stopSharedInstallation: true,
          observedCancellation: false,
          automaticCleanupReplayAllowed: false,
        },
        runtimeEventRefs: [],
      },
      db,
    );
    const calls: Array<{ channel: string }> = [];
    const unknownLease = await runConsumerPositiveComposition({
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: artifactRoot(),
      db,
      invoke: invokeMock(calls) as never,
      readEvents: vi.fn(async () => [readyEvent]) as never,
      exportDiagnostics: vi.fn(async () => ({
        path: "x",
        externalSharing: false as const,
      })) as never,
    });
    expect(unknownLease.classification).toBe("composition_error");
    expect(unknownLease.error).toContain("lease release not strictly derivable");
    const exportArtifact = JSON.parse(
      readFileSync(
        unknownLease.artifactPaths["consumer-provenance-export.json"] as string,
      ).toString("utf8"),
    );
    // outcome_unknown is NEVER rewritten to release_observed.
    expect(exportArtifact.leaseCancelOutcome).toBeNull();
    expect(exportArtifact.rawLeaseCancelOutcome).toMatchObject({ outcome: "outcome_unknown" });
  });

  it("does not complete when runtime diagnostics export fails", async () => {
    seedTerminalExecution("review-1", "child-1");
    const calls: Array<{ channel: string }> = [];
    const diagFail = await runConsumerPositiveComposition({
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: artifactRoot(),
      db,
      invoke: invokeMock(calls) as never,
      readEvents: vi.fn(async () => [readyEvent]) as never,
      exportDiagnostics: vi.fn(async () => {
        throw new Error("diagnostics unavailable");
      }) as never,
    });
    expect(diagFail.classification).toBe("composition_error");
    expect(diagFail.error).toContain("diagnostics");
  });
});
