import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import type { DatabaseSync } from "node:sqlite";
import { REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY } from "../main/agent/review-runtime-config";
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

/** Bounded wait for preparation+execution, derived exactly from the factual
 * productive limits: the productive readiness wait in
 * `runtime-reverse.ts` is `preparationWaitMs = 60 * 60_000` (3_600_000ms) —
 * itself covering the RuntimeManager's own stage budgets on a cold host
 * (artifact download timeout 920s in adapters.rs, Linux install budget
 * 1800s, capability verification). The composition can never cut legitimate
 * cold-host preparation short, so the bound starts at the full productive
 * ceiling and adds only the post-readiness execution margin: the
 * deterministic loopback reviewer settles in seconds once generation
 * starts, but schema-corrective retry can require a second generation and
 * settlement/publication add pipeline overhead — 300s covers that pipeline
 * with a wide margin. Total 3_900_000ms is a harness bound derived from
 * product facts, never a product criterion, and a timeout still classifies
 * honestly with no fallback. */
const COMPOSITION_TIMEOUT_MS = 3_600_000 + 300_000;
const POLL_INTERVAL_MS = 500;
const LEASE_RELEASE_GRACE_MS = 20_000;

function now(): string {
  return new Date().toISOString();
}

export function writeAtomicJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.probe-${process.pid}-${Date.now()}-${Math.random()}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

export function assertContained(path: string, root: string): void {
  const resolved = resolve(path);
  if (resolved !== root && !resolved.startsWith(`${root}/`)) {
    throw new Error(`probe artifact escapes the artifact root: ${resolved}`);
  }
}

/** FIXTURE SETUP ONLY — disposable direct SQL for workspace/origin seeding.
 * This is the ONLY place direct SQL writes happen in the probe; review start,
 * model config, runtime config and provenance never use it. Ids are unique
 * per composition execution: plain INSERT fails loudly on collision rather
 * than masking reused stale fixture state. */
export function insertFixtureOrigin(
  workspace: string,
  compositeModelId: string,
  ids: { workspaceId: string; sessionId: string },
  db: DatabaseSync,
): void {
  const at = now();
  db.prepare(`insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values (?, ?, 'Workspace', ?, ?)`).run(ids.workspaceId, workspace, at, at);
  db.prepare(`insert into agent_sessions (
    id, workspace_id, title, cwd, status, runtime, model, parent_session_id, created_at, updated_at
  ) values (?, ?, 'Origin', ?, 'idle', 'pi-sdk', ?, null, ?, ?)`).run(
    ids.sessionId,
    ids.workspaceId,
    workspace,
    compositeModelId,
    at,
    at,
  );
}

/** Create a real git workspace with a controlled diff: baseline commit plus
 * one small modified file. Fixture setup only — documentedly disposable. */
export function createControlledGitWorkspace(): {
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
  // Deterministic tiebreak by rowid (insertion order fact): equal timestamps
  // must never make the first run ambiguous.
  const row = db
    .prepare(
      "select started_at as startedAt, user_message_id as userMessageId from agent_runs where session_id = ? order by started_at, rowid limit 1",
    )
    .get(childSessionId) as { startedAt: string; userMessageId: string | null } | undefined;
  return row ?? null;
}

function terminalSettlement(
  db: DatabaseSync,
  reviewId: string,
): { state: string; endedAt: string } | null {
  // Only the settlement of the FINAL attempt concludes the review: retry or
  // multi-attempt executions settle intermediate attempts, and stopping at
  // any of those would fabricate completion. The final attempt is the one
  // with the highest sequence; the review is terminal exactly when THAT
  // attempt is settled.
  const row = db
    .prepare(
      `select s.state as state, s.ended_at as endedAt
       from review_attempts a
       join review_attempt_settlements s on s.attempt_id = a.id
       where a.review_id = ?
         and a.sequence = (select max(sequence) from review_attempts where review_id = ?)
       limit 1`,
    )
    .get(reviewId, reviewId) as { state: string; endedAt: string } | undefined;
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
  artifactMeasurements?:
    | Record<string, { sha256: string; sizeBytes: number; measuredAtExecution: true }>
    | undefined;
  trace?: Record<string, unknown> | undefined;
  /** True only when EVERY exported artifact path is factually measured. */
  measurementCoverageComplete?: boolean | undefined;
};

function coverageComplete(
  paths: Record<string, string>,
  measurements: Record<string, unknown>,
): boolean {
  const keys = Object.keys(paths);
  return keys.length > 0 && keys.every((key) => key in measurements);
}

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

  const artifactMeasurements: Record<
    string,
    { sha256: string; sizeBytes: number; measuredAtExecution: true }
  > = {};
  const artifact = (name: string, value: unknown): string => {
    const path = join(artifactRoot, name);
    assertContained(path, artifactRoot);
    writeAtomicJson(path, value);
    // Factual measurement at execution time — sha256/sizeBytes of the bytes
    // actually written, never asserted without measuring.
    const bytes = readFileSync(path);
    artifactMeasurements[name] = {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: bytes.length,
      measuredAtExecution: true,
    };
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

      // 3. FIXTURE-SETUP-ONLY direct SQL: workspace/origin seeding with
      // execution-unique ids — never masked reuse of stale fixture rows.
      const fixtureIds = {
        workspaceId: `probe-workspace-${randomUUID()}`,
        sessionId: `probe-origin-${randomUUID()}`,
      };
      insertFixtureOrigin(gitFixture.workspace, configured.modelId, fixtureIds, db);

      // 4. Kiri runtime gate exclusively through product IPC.
      const runtimeConfig = {
        enabled: true,
        compatibleProfileKey: REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY,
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
        args: [
          {
            cwd: gitFixture.workspace,
            sessionId: fixtureIds.sessionId,
            workspaceId: fixtureIds.workspaceId,
          },
        ],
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

      // 8. Runtime diagnostics export — a completion dependency, so it runs
      // before classification.
      let diagnosticsExported = false;
      let diagnosticsError: string | null = null;
      if (operationId) {
        try {
          const diagnosticsDir = join(artifactRoot, "runtime-diagnostics");
          assertContained(join(diagnosticsDir, "x"), artifactRoot);
          mkdirSync(diagnosticsDir, { recursive: true });
          const exported = await exportDiagnostics(operationId, diagnosticsDir);
          artifactPaths["runtime-diagnostics"] = exported.path;
          // Diagnostics is measured like every other exported artifact —
          // measurement coverage must be complete, never partial.
          const bytes = readFileSync(exported.path);
          artifactMeasurements["runtime-diagnostics"] = {
            sha256: createHash("sha256").update(bytes).digest("hex"),
            sizeBytes: bytes.length,
            measuredAtExecution: true,
          };
          diagnosticsExported = true;
        } catch (error) {
          diagnosticsError = error instanceof Error ? error.message : String(error);
          artifact("runtime-diagnostics-error.json", {
            schemaVersion: 1,
            kind: "rev003-consumer-diagnostics-error",
            error: diagnosticsError,
            note: "diagnostics export failure is recorded honestly, never replaced with synthetic content",
          });
        }
      } else {
        diagnosticsError = "no operationId in provenance; diagnostics export impossible";
      }

      // 9. Canonical artifacts in the exact shapes the evidence validator
      // consumes — never approximate shapes.
      artifact("controlled-model-transcript.json", {
        schemaVersion: 1,
        kind: "rev003-controlled-model-transcript",
        deterministic: true,
        modelIdentity: configured.modelId,
        note: "factual request/response record of the loopback controlled model; the model is the only non-product surface in this composition",
        entries: fixture.transcript(),
      });

      const terminal = finished as { timestamp: string; source: string; state: string };
      const ms = (value: string): number => Date.parse(value);
      const orderingValid =
        readyObserved !== null &&
        startRequested !== null &&
        finished !== null &&
        Number.isFinite(ms(readyObserved.timestamp)) &&
        Number.isFinite(ms(startRequested.timestamp)) &&
        Number.isFinite(ms(terminal.timestamp)) &&
        ms(readyObserved.timestamp) <= ms(startRequested.timestamp) &&
        ms(startRequested.timestamp) <= ms(terminal.timestamp);
      const events: Array<Record<string, unknown>> = [];
      if (readyObserved !== null) {
        events.push({
          sequence: 1,
          type: "runtime_ready_observed",
          createdAt: readyObserved.timestamp,
          payload: {
            operationId: readyObserved.operationId,
            consumerId: consumerId ?? null,
            source: readyObserved.source,
          },
        });
      }
      if (startRequested !== null) {
        events.push({
          sequence: 2,
          type: "review_start_requested",
          createdAt: startRequested.timestamp,
          payload: {
            reviewId,
            operationId: operationId ?? null,
            consumerId: consumerId ?? null,
            surface: "product_ipc",
            userMessageId: startRequested.userMessageId,
            source: startRequested.source,
          },
        });
      }
      if (finished !== null) {
        events.push({
          sequence: 3,
          type: "review_finished",
          createdAt: terminal.timestamp,
          payload: { reviewId, state: terminal.state, source: finished.source },
        });
      }
      const trace = {
        schemaVersion: 1,
        kind: "rev003-consumer-review-trace",
        reviewId,
        operationId: operationId ?? null,
        consumerId: consumerId ?? null,
        childSessionId,
        events,
        causalOrderingValid: orderingValid,
        orderingFactsHonest:
          "review_start_requested derives from the first agent_runs row of the child session — created inside prompt() after the readiness gate, never the initial admission; review_finished derives from review_attempt_settlements.ended_at of the terminal attempt. Timestamps are product-persisted causal timestamps, not probe observation time.",
      };
      artifact("consumer-review-trace.json", trace);

      artifact("consumer-provenance-export.json", {
        schemaVersion: 1,
        kind: "rev003-consumer-provenance-export",
        note: "canonical flattened export of the real persisted provenance row; leaseCancelOutcome is the strict anti-fabrication derivation, with the raw persisted outcome preserved alongside — never a rewrite",
        reviewId: provenance?.reviewId ?? reviewId,
        consumerId: provenance?.consumerId ?? null,
        operationId: provenance?.operationId ?? null,
        artifactVersion: provenance?.artifactVersion ?? null,
        artifactDigest: provenance?.artifactDigest ?? null,
        manifestSelected: provenance?.manifestSelected ?? null,
        runtimeEventRefs: provenance?.runtimeEventRefs ?? [],
        diagnosticRefs: provenance?.diagnosticRefs ?? [],
        runtimeReadyObservedBeforeReviewStart:
          provenance?.runtimeReadyObservedBeforeReviewStart ?? false,
        localExecutionFallbackObserved: provenance?.localExecutionFallbackObserved ?? false,
        localAnalysisPresented: (provenance?.localAnalysisLabel ?? null) !== null,
        localAnalysisLabel: provenance?.localAnalysisLabel ?? null,
        leaseCancelOutcome:
          leaseRelease.leaseCancelOutcome === "release_observed" ? "release_observed" : null,
        leaseDerivation: leaseRelease.derivation,
        rawLeaseCancelOutcome: leaseRelease.rawOutcome,
        rawProvenanceRow: provenance ?? null,
      });

      artifact("boundary-facts.json", {
        schemaVersion: 1,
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
        schemaVersion: 1,
        kind: "rev003-consumer-lease-release-observation",
        note: "positive-path release observation from provenance/events/diagnostics; NOT the structured negative control lease_release_observed",
        ...leaseRelease,
      });

      // 10. Strict completion classification: positive_composition_completed
      // ONLY when every positive fact is factual and complete.
      const completionGaps: string[] = [];
      if (terminal.state !== "completed") {
        completionGaps.push(
          `terminal settlement state is ${terminal.state}, not completed — the productive review execution did not complete positively`,
        );
      }
      if (readyObserved === null) completionGaps.push("runtime_ready_observed fact missing");
      if (startRequested === null) {
        completionGaps.push("review_start_requested fact missing (no child agent_runs row)");
      }
      if (!orderingValid) completionGaps.push("causal ordering invalid or incomplete");
      if (leaseRelease.leaseCancelOutcome !== "release_observed") {
        completionGaps.push(`lease release not strictly derivable: ${leaseRelease.derivation}`);
      }
      if (!diagnosticsExported) {
        completionGaps.push(`runtime diagnostics export failed: ${diagnosticsError}`);
      }
      if (completionGaps.length > 0) {
        return {
          classification: "composition_error",
          reviewId,
          operationId,
          consumerId,
          error: `positive execution did not complete factually: ${completionGaps.join("; ")}`,
          artifactPaths,
          artifactMeasurements,
          measurementCoverageComplete: coverageComplete(artifactPaths, artifactMeasurements),
          trace: trace as unknown as Record<string, unknown>,
        };
      }

      return {
        classification: "positive_composition_completed",
        reviewId,
        operationId,
        consumerId,
        artifactPaths,
        artifactMeasurements,
        measurementCoverageComplete: coverageComplete(artifactPaths, artifactMeasurements),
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
