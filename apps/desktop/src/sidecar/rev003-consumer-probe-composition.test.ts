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
  ).run("run-1", childSessionId, "user-message-1", startedAt);
  db.prepare(
    "insert into review_attempts (id, review_id, sequence, started_at) values ('attempt-1', ?, 1, ?)",
  ).run(reviewId, startedAt);
  db.prepare(
    "insert into review_attempt_settlements (attempt_id, state, ended_at) values ('attempt-1', 'completed', '2026-01-01T00:00:05.000Z')",
  ).run();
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
    const result = await runConsumerPositiveComposition({
      rpcPort: 1,
      rpcToken: "token",
      artifactRoot: artifactRoot(),
      db,
      invoke: invokeMock(calls) as never,
      readEvents: vi.fn(async () => [readyEvent]) as never,
      exportDiagnostics: vi.fn(async () => ({
        path: join(artifactRoot(), "x"),
        externalSharing: false as const,
      })) as never,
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
    expect(trace.kind).toBe("rev003-consumer-review-trace");
    // Factual ordering: operation.ready event → first child agent_runs row → settlement.
    expect(trace.ordering.runtime_ready_observed.timestamp).toBe("2026-01-01T00:00:01.000Z");
    expect(trace.ordering.runtime_ready_observed.source).toBe(
      "runtime_manager_event:operation.ready",
    );
    expect(trace.ordering.review_start_requested.timestamp).toBe("2026-01-01T00:00:02.000Z");
    expect(trace.ordering.review_start_requested.source).toBe(
      "agent_runs.first_row_of_child_session_post_gate",
    );
    expect(trace.ordering.review_finished.timestamp).toBe("2026-01-01T00:00:05.000Z");
    expect(trace.ordering.review_finished.source).toBe("review_attempt_settlements.ended_at");
    expect(trace.causalOrderingValid).toBe(true);
    expect(trace.operationId).toBe("operation-1");
    expect(trace.consumerId).toBe("agent-review:review-1");

    // Provenance export is verbatim — no field rewriting.
    const exportArtifact = JSON.parse(
      readFileSync(result.artifactPaths["consumer-provenance-export.json"] as string).toString(
        "utf8",
      ),
    );
    expect(exportArtifact.provenance).toEqual(
      JSON.parse(JSON.stringify(readReviewRuntimeProvenance("review-1", db))),
    );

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
});
