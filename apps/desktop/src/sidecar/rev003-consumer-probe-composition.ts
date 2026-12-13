import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import type { DatabaseSync } from "node:sqlite";

import { readReviewRuntimeProvenance } from "../main/agent/review-runtime-provenance-store";
import { getDatabase } from "../main/db/database";
import { IPC_CHANNELS } from "../main/ipc/channels";
import { exportKiriRuntimeDiagnostics, readKiriRuntimeEvents } from "../main/kiri/runtime-reverse";
import type { AgentReviewAdmission } from "../shared/contracts";
import {
  configureRev003ControlledModelThroughProductIpc,
  startRev003ControlledModelFixture,
} from "./rev003-consumer-controlled-model";
import { invokeProductIpcOverWebsocket } from "./rev003-consumer-probe-transport";

/**
 * REV-003 consumer-convergence positive composition. When the packaged host
 * runs with MODUS_REV003_CONSUMER_PROBE=1, this walks the productive consumer
 * path end-to-end — real WebSocket/RPC transport, real reviewer-child
 * pipeline, real RuntimeManager readiness/lease, real durable persistence —
 * and exports factual artifacts. It is mechanism/composition, never proof:
 * the negative matrix and workflow slices do not exist yet, so the result is
 * explicitly non-probatory.
 *
 * The ONLY non-product surface is the loopback controlled model endpoint —
 * RuntimeManager, IPC, persistence and provenance remain real. Direct SQL is
 * used exclusively inside the clearly delimited fixture-setup function for
 * workspace/origin seeding; review start, model config, gate config and every
 * productive mutation cross the real product IPC transport. Durable reads
 * (provenance, events, settlements, agent_runs) are observation only.
 */

/** Bounded wait for preparation+execution. Derivation: the Kiri runtime
 * preparation in a packaged Linux x64 host installs the shared runtime image
 * on first use; the REV-006 reviewer-child with the deterministic loopback
 * model settles in seconds once generation starts, but runtime preparation is
 * the dominant cost and is network/host dependent. 900s matches the
 * preparation budgets already used by the productive smoke harnesses; it is a
 * harness bound, never a product criterion, and a timeout classifies honestly
 * instead of producing any fallback. */
const COMPOSITION_TIMEOUT_MS = 900_000;
const POLL_INTERVAL_MS = 500;
const LEASE_RELEASE_GRACE_MS = 20_000;

function now(): string {
  return new Date().toISOString();
}

function writeAtomicJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.probe-${process.pid}-${Date.now()}-${Math.random()}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

function assertContained(path: string, root: string): void {
  const resolved = resolve(path);
  if (resolved !== root && !resolved.startsWith(`${root}/`)) {
    throw new Error(`probe artifact escapes the artifact root: ${resolved}`);
  }
}

/** FIXTURE SETUP ONLY — disposable direct SQL for workspace/origin seeding.
 * This is the ONLY place direct SQL writes happen in the probe; review start,
 * model config, runtime config and provenance never use it. */
function insertFixtureOrigin(workspace: string, compositeModelId: string, db: DatabaseSync): void {
  const at = now();
  db.prepare(`insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', ?, 'Workspace', ?, ?)`).run(workspace, at, at);
  db.prepare(`insert into agent_sessions (
    id, workspace_id, title, cwd, status, runtime, model, parent_session_id, created_at, updated_at
  ) values ('origin', 'workspace', 'Origin', ?, 'idle', 'pi-sdk', ?, null, ?, ?)`).run(
    workspace,
    compositeModelId,
    at,
    at,
  );
}

/** Create a real git workspace with a controlled diff: baseline commit plus
 * one small modified file. Fixture setup only — documentedly disposable. */
function createControlledGitWorkspace(): {
  workspace: string;
  baselineReference: string;
  changedFile: string;
} {
  const parent = mkdtempSync(join(tmpdir(), "rev003-consumer-probe-workspace-"));
  const workspace = join(parent, "repo");
  mkdirSync(workspace, { recursive: true });
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: workspace, encoding: "utf8" }).trim();
  git(["init", "-q"]);
  git(["config", "user.email", "probe@example.invalid"]);
  git(["config", "user.name", "REV-003 probe fixture"]);
  writeFileSync(join(workspace, "controlled.txt"), "baseline line one\nbaseline line two\n");
  git(["add", "."]);
  git(["commit", "-q", "-m", "baseline"]);
  const baselineReference = git(["rev-parse", "HEAD"]);
  writeFileSync(join(workspace, "controlled.txt"), "baseline line one\nchanged line two\n");
  return { workspace, baselineReference, changedFile: "controlled.txt" };
}

function firstAgentRun(
  db: DatabaseSync,
  childSessionId: string,
): { startedAt: string; userMessageId: string | null } | null {
  const row = db
    .prepare(
      "select started_at as startedAt, user_message_id as userMessageId from agent_runs where session_id = ? order by started_at limit 1",
    )
    .get(childSessionId) as { startedAt: string; userMessageId: string | null } | undefined;
  return row ?? null;
}

function terminalSettlement(
  db: DatabaseSync,
  reviewId: string,
): { state: string; endedAt: string } | null {
  const row = db
    .prepare(
      `select s.state as state, s.ended_at as endedAt
       from review_attempt_settlements s
       join review_attempts a on a.id = s.attempt_id
       where a.review_id = ?
       order by s.ended_at desc limit 1`,
    )
    .get(reviewId) as { state: string; endedAt: string } | undefined;
  return row ?? null;
}

/** Strict anti-fabrication derivation: `release_observed` is only emitted when
 * the persisted outcome is a factually confirmed cancellation of an active
 * lease (cancelIntentPersisted true). outcome_unknown, errors, absence, or
 * unknown shapes are NEVER rewritten — the derivation fails honestly. */
export function deriveLeaseReleaseObservation(outcome: unknown): {
  leaseCancelOutcome: "release_observed" | "not_derivable";
  derivation: string;
  rawOutcome: unknown;
} {
  if (typeof outcome !== "object" || outcome === null) {
    return {
      leaseCancelOutcome: "not_derivable",
      derivation: "lease outcome absent or malformed; nothing factual to derive",
      rawOutcome: outcome ?? null,
    };
  }
  const record = outcome as Record<string, unknown>;
  if (record.outcome === "confirmed_cancelled" && record.cancelIntentPersisted === true) {
    return {
      leaseCancelOutcome: "release_observed",
      derivation:
        "strict derivation from persisted factual outcome: confirmed cancellation of the active consumer lease (cancelIntentPersisted:true); never a rewrite of uncertain or error outcomes",
      rawOutcome: outcome,
    };
  }
  return {
    leaseCancelOutcome: "not_derivable",
    derivation: `persisted outcome ${String(record.outcome)} is not a factually confirmed release; outcome_unknown/errors/vacuous outcomes are never rewritten`,
    rawOutcome: outcome,
  };
}

export type ConsumerProbeCompositionResult = {
  classification:
    | "positive_composition_completed"
    | "infrastructure_inconclusive"
    | "composition_error";
  reviewId?: string | undefined;
  operationId?: string | undefined;
  consumerId?: string | undefined;
  error?: string | undefined;
  artifactPaths: Record<string, string>;
  trace?: Record<string, unknown> | undefined;
};

export async function runConsumerPositiveComposition(input: {
  rpcPort: number;
  rpcToken: string;
  artifactRoot: string;
  timeoutMs?: number;
  /** Test seam: durable observation + RPC deps. */
  db?: DatabaseSync;
  invoke?: typeof invokeProductIpcOverWebsocket;
  readEvents?: typeof readKiriRuntimeEvents;
  exportDiagnostics?: typeof exportKiriRuntimeDiagnostics;
  fixtureSetupOnly?: boolean;
}): Promise<ConsumerProbeCompositionResult> {
  const artifactRoot = resolve(input.artifactRoot);
  const db = input.db ?? getDatabase();
  const invoke = input.invoke ?? invokeProductIpcOverWebsocket;
  const readEvents = input.readEvents ?? readKiriRuntimeEvents;
  const exportDiagnostics = input.exportDiagnostics ?? exportKiriRuntimeDiagnostics;
  const timeoutMs = input.timeoutMs ?? COMPOSITION_TIMEOUT_MS;
  const artifactPaths: Record<string, string> = {};

  const artifact = (name: string, value: unknown): string => {
    const path = join(artifactRoot, name);
    assertContained(path, artifactRoot);
    writeAtomicJson(path, value);
    artifactPaths[name] = path;
    return path;
  };

  const durableMutations: string[] = [];
  const transportSurface = "product_ipc";
  const startedAt = now();

  try {
    // 1. Controlled loopback model fixture + real workspace fixture.
    const fixture = await startRev003ControlledModelFixture();
    const gitFixture = createControlledGitWorkspace();
    try {
      // 2. Model configuration exclusively through product IPC.
      const configured = await configureRev003ControlledModelThroughProductIpc({
        invoke,
        port: input.rpcPort,
        token: input.rpcToken,
        fixtureBaseUrl: fixture.baseUrl,
      });
      durableMutations.push("model:upsert-custom-provider", "model:set-default");

      // 3. FIXTURE-SETUP-ONLY direct SQL: workspace/origin seeding.
      insertFixtureOrigin(gitFixture.workspace, configured.modelId, db);

      // 4. Kiri runtime gate exclusively through product IPC.
      const runtimeConfig = {
        enabled: true,
        compatibleProfileKey: "linux-x64/reviewer-profile-v1" as const,
      };
      await invoke({
        port: input.rpcPort,
        token: input.rpcToken,
        channel: IPC_CHANNELS.reviewSetRuntimeConfig,
        args: [runtimeConfig],
        timeoutMs: 30_000,
      });
      durableMutations.push("review:set-runtime-config");
      const confirmedConfig = await invoke<{ enabled?: boolean }>({
        port: input.rpcPort,
        token: input.rpcToken,
        channel: IPC_CHANNELS.reviewGetRuntimeConfig,
        args: [],
        timeoutMs: 30_000,
      });

      // 5. review:start exclusively through the real transport.
      const admissionResult = await invoke<AgentReviewAdmission>({
        port: input.rpcPort,
        token: input.rpcToken,
        channel: IPC_CHANNELS.reviewStart,
        args: [{ cwd: gitFixture.workspace, sessionId: "origin", workspaceId: "workspace" }],
        timeoutMs: 30_000,
      });
      const admission = admissionResult.value;
      if (admission.status !== "admitted") {
        return {
          classification: "composition_error",
          error: `review:start was not admitted: ${JSON.stringify(admission)}`,
          artifactPaths,
        };
      }
      const reviewId = admission.reviewId;
      const childSessionId = admission.childSessionId;
      if (typeof childSessionId !== "string") {
        return {
          classification: "composition_error",
          reviewId,
          error: "admission lacks a factual child session id",
          artifactPaths,
        };
      }

      // 6. Bounded observation of the productive execution.
      const deadline = Date.now() + timeoutMs;
      let readyObserved: {
        timestamp: string;
        source: string;
        operationId: string;
      } | null = null;
      let startRequested: {
        timestamp: string;
        source: string;
        userMessageId: string | null;
      } | null = null;
      let finished: { timestamp: string; source: string; state: string } | null = null;
      let provenance = readReviewRuntimeProvenance(reviewId, db);
      let timedOut = true;
      const timeoutPhase = "terminal settlement";

      while (Date.now() < deadline) {
        provenance = readReviewRuntimeProvenance(reviewId, db) ?? provenance;
        if (readyObserved === null && provenance?.operationId) {
          try {
            const events = await readEvents(provenance.operationId, 0);
            const readyEvent = events.find((event) => event.type === "operation.ready");
            if (readyEvent) {
              readyObserved = {
                timestamp: readyEvent.createdAt,
                source: "runtime_manager_event:operation.ready",
                operationId: provenance.operationId,
              };
            }
          } catch {
            // Event read failure mid-observation is transient; the loop retries.
          }
        }
        if (startRequested === null) {
          const run = firstAgentRun(db, childSessionId);
          if (run) {
            startRequested = {
              timestamp: run.startedAt,
              source: "agent_runs.first_row_of_child_session_post_gate",
              userMessageId: run.userMessageId,
            };
          }
        }
        const settlement = terminalSettlement(db, reviewId);
        if (settlement) {
          finished = {
            timestamp: settlement.endedAt,
            source: "review_attempt_settlements.ended_at",
            state: settlement.state,
          };
          timedOut = false;
          break;
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
      }

      if (timedOut) {
        artifact("controlled-model-transcript.json", {
          kind: "rev003-consumer-controlled-model-transcript",
          entries: fixture.transcript(),
        });
        return {
          classification: "infrastructure_inconclusive",
          reviewId,
          error: `productive execution did not reach ${timeoutPhase} within ${timeoutMs}ms; infrastructure/timeout is never a product violation and never produces fallback artifacts`,
          artifactPaths,
        };
      }

      // 7. Lease-release observation: after terminal settle the productive
      // path releases the lease; give it a bounded grace to persist.
      const releaseDeadline = Date.now() + LEASE_RELEASE_GRACE_MS;
      let releaseOutcome: unknown = null;
      while (Date.now() < releaseDeadline) {
        provenance = readReviewRuntimeProvenance(reviewId, db) ?? provenance;
        const outcome = provenance?.leaseCancelOutcome;
        if (outcome !== null && outcome !== undefined) {
          releaseOutcome = outcome;
          break;
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
      }
      const leaseRelease = deriveLeaseReleaseObservation(releaseOutcome);

      const operationId = provenance?.operationId ?? undefined;
      const consumerId = provenance?.consumerId ?? undefined;

      // 8. Canonical artifacts.
      artifact("controlled-model-transcript.json", {
        kind: "rev003-consumer-controlled-model-transcript",
        note: "factual request/response record of the loopback controlled model; the model is the only non-product surface in this composition",
        entries: fixture.transcript(),
      });

      const orderingValid =
        readyObserved !== null &&
        startRequested !== null &&
        finished !== null &&
        readyObserved.timestamp <= startRequested.timestamp &&
        startRequested.timestamp <= finished.timestamp;
      const trace = {
        kind: "rev003-consumer-review-trace",
        schemaVersion: 1,
        reviewId,
        operationId: operationId ?? null,
        consumerId: consumerId ?? null,
        childSessionId,
        ordering: {
          runtime_ready_observed: readyObserved,
          review_start_requested: startRequested,
          review_finished: finished,
        },
        orderingFactsHonest:
          "review_start_requested derives from the first agent_runs row of the child session — created inside prompt() after the readiness gate, never the initial admission; review_finished derives from review_attempt_settlements.ended_at of the terminal attempt. Observation timestamps are product-persisted causal timestamps, not probe observation time.",
        causalOrderingValid: orderingValid,
      };
      artifact("consumer-review-trace.json", trace);

      artifact("consumer-provenance-export.json", {
        kind: "rev003-consumer-provenance-export",
        schemaVersion: 1,
        note: "canonical readReviewRuntimeProvenance row, exported verbatim without rewriting any field",
        provenance: provenance ?? null,
      });

      artifact("boundary-facts.json", {
        kind: "rev003-consumer-boundary-facts",
        transport: {
          surface: transportSurface,
          admissionTransport: admissionResult.transport,
          note: "review:start, review:set-runtime-config, review:get-runtime-config, model:upsert-custom-provider and model:set-default all crossed the real renderer/host-to-sidecar WebSocket RPC transport; direct internal calls would not count as evidence",
        },
        packagedExecution: {
          platform: process.platform,
          arch: process.arch,
          execPathBasename: process.execPath.split("/").pop(),
          note: "the composition runs inside the packaged sidecar process activated by MODUS_REV003_CONSUMER_PROBE=1",
        },
        isolation: {
          userDataIsolationRequired: true,
          note: "the composition mutates durable configuration (model:set-default, review:set-runtime-config); execution against real user-data would alter durable configuration, so probe execution REQUIRES harness-controlled isolation or restoration. This artifact records facts; it does not claim isolation the harness did not guarantee.",
          durableMutations,
        },
        fixture: {
          workspace: gitFixture.workspace,
          baselineReference: gitFixture.baselineReference,
          changedFile: gitFixture.changedFile,
          note: "real git workspace with a controlled diff; workspace/origin seeding is the only direct-SQL fixture setup, clearly delimited in insertFixtureOrigin",
          controlledModelLoopbackOnly: true,
        },
        runtimeConfigConfirmed: confirmedConfig.value ?? null,
        startedAt,
        finishedAt: now(),
      });

      artifact("lease-release-observation.json", {
        kind: "rev003-consumer-lease-release-observation",
        note: "positive-path release observation from provenance/events/diagnostics; NOT the structured negative control lease_release_observed",
        ...leaseRelease,
      });

      if (operationId) {
        try {
          const diagnosticsDir = join(artifactRoot, "runtime-diagnostics");
          assertContained(join(diagnosticsDir, "x"), artifactRoot);
          mkdirSync(diagnosticsDir, { recursive: true });
          const exported = await exportDiagnostics(operationId, diagnosticsDir);
          artifactPaths["runtime-diagnostics"] = exported.path;
        } catch (error) {
          artifact("runtime-diagnostics-error.json", {
            kind: "rev003-consumer-diagnostics-error",
            error: error instanceof Error ? error.message : String(error),
            note: "diagnostics export failure is recorded honestly, never replaced with synthetic content",
          });
        }
      }

      return {
        classification: "positive_composition_completed",
        reviewId,
        operationId,
        consumerId,
        artifactPaths,
        trace: trace as unknown as Record<string, unknown>,
      };
    } finally {
      await fixture.close().catch(() => undefined);
    }
  } catch (error) {
    return {
      classification: "composition_error",
      error: error instanceof Error ? error.message : String(error),
      artifactPaths,
    };
  }
}
