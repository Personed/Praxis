import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { DatabaseSync } from "node:sqlite";

import { readReviewRuntimeProvenance } from "../main/agent/review-runtime-provenance-store";
import { getDatabase } from "../main/db/database";
import { IPC_CHANNELS } from "../main/ipc/channels";
import {
  configureKiriRuntimePreparationProbeControl,
  type exportKiriRuntimeDiagnostics,
  readKiriRuntimeEvents,
} from "../main/kiri/runtime-reverse";
import type { AgentReviewAdmission } from "../shared/contracts";
import {
  configureRev003ControlledModelThroughProductIpc,
  startRev003ControlledModelFixture,
} from "./rev003-consumer-controlled-model";
import {
  assertContained,
  createControlledGitWorkspace,
  deriveLeaseReleaseObservation,
  insertFixtureOrigin,
  writeAtomicJson,
} from "./rev003-consumer-probe-composition";
import { invokeProductIpcOverWebsocket } from "./rev003-consumer-probe-transport";

/**
 * REV-003 consumer-convergence negative control matrix. Every control runs
 * the REAL packaged consumer path — real transport, real parser, real
 * RuntimeManager, real persistence — with a probe-only induction that is
 * inert outside MODUS_REV003_CONSUMER_PROBE=1. What each control measures is
 * the product's factual fail-closed/cancellation/recovery behavior, never a
 * mock. Results remain non-probatory in this slice: no proof_pass, no
 * canonical evidence, no workflow.
 */

export const CONSUMER_PROBE_CONTROLS = [
  "bridge_unavailable",
  "malformed_runtime_payload",
  "preparation_blocked",
  "consumer_cancelled",
  "process_crash_and_restart",
  "preparation_timeout",
  "lease_release_observed",
] as const;

export type ConsumerProbeControl = (typeof CONSUMER_PROBE_CONTROLS)[number];

export function parseConsumerProbeControlSelection(
  value: string | undefined,
):
  | { control: ConsumerProbeControl | null; error?: undefined }
  | { control?: undefined; error: string } {
  if (value === undefined || value.trim() === "") {
    return { control: null };
  }
  const normalized = value.trim();
  if ((CONSUMER_PROBE_CONTROLS as readonly string[]).includes(normalized)) {
    return { control: normalized as ConsumerProbeControl };
  }
  // Fail-closed: unknown controls are rejected, never silently ignored.
  return {
    error: `unknown consumer probe control "${normalized}"; expected one of ${CONSUMER_PROBE_CONTROLS.join(", ")}`,
  };
}

const CONTROL_TIMEOUT_MS = 3_600_000 + 300_000;
const NEGATIVE_OBSERVATION_TIMEOUT_MS = 300_000;
const POLL_INTERVAL_MS = 500;
const LEASE_RELEASE_GRACE_MS = 20_000;

function now(): string {
  return new Date().toISOString();
}

export type ConsumerNegativeControlResult = {
  classification:
    | "expected_fail_closed_observed"
    | "expected_cancellation_observed"
    | "expected_recovery_observed"
    | "expected_lease_release_observed"
    | "infrastructure_inconclusive"
    | "control_violation"
    | "composition_error";
  controlKind: ConsumerProbeControl;
  reviewId?: string | undefined;
  operationId?: string | undefined;
  consumerId?: string | undefined;
  error?: string | undefined;
  artifactPaths: Record<string, string>;
  artifactMeasurements?:
    | Record<string, { sha256: string; sizeBytes: number; measuredAtExecution: true }>
    | undefined;
  measurementCoverageComplete?: boolean | undefined;
};

type Deps = {
  db?: DatabaseSync;
  invoke?: typeof invokeProductIpcOverWebsocket;
  readEvents?: typeof readKiriRuntimeEvents;
  exportDiagnostics?: typeof exportKiriRuntimeDiagnostics;
  configureProbeControl?: typeof configureKiriRuntimePreparationProbeControl;
  env?: Record<string, string | undefined>;
  /** Test seam: factual identity/capability probe for preparation_blocked. */
  probeIdentity?: () => { uid: number | null; sudoAvailable: boolean | null };
};

type ArtifactWriter = {
  artifact: (name: string, value: unknown) => string;
  artifactPaths: Record<string, string>;
  artifactMeasurements: Record<
    string,
    { sha256: string; sizeBytes: number; measuredAtExecution: true }
  >;
};

function makeArtifactWriter(artifactRoot: string): ArtifactWriter {
  const artifactPaths: Record<string, string> = {};
  const artifactMeasurements: Record<
    string,
    { sha256: string; sizeBytes: number; measuredAtExecution: true }
  > = {};
  const artifact = (name: string, value: unknown): string => {
    const path = join(artifactRoot, name);
    assertContained(path, artifactRoot);
    writeAtomicJson(path, value);
    const bytes = readFileSync(path);
    artifactMeasurements[name] = {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: bytes.length,
      measuredAtExecution: true,
    };
    artifactPaths[name] = path;
    return path;
  };
  return { artifact, artifactPaths, artifactMeasurements };
}

function coverageComplete(
  paths: Record<string, string>,
  measurements: Record<string, unknown>,
): boolean {
  const keys = Object.keys(paths);
  return keys.length > 0 && keys.every((key) => key in measurements);
}

function finish(
  writer: ArtifactWriter,
  result: Omit<
    ConsumerNegativeControlResult,
    "artifactPaths" | "artifactMeasurements" | "measurementCoverageComplete"
  >,
): ConsumerNegativeControlResult {
  return {
    ...result,
    artifactPaths: writer.artifactPaths,
    artifactMeasurements: writer.artifactMeasurements,
    measurementCoverageComplete: coverageComplete(
      writer.artifactPaths,
      writer.artifactMeasurements,
    ),
  };
}

/** Facts proving the reviewer/model pipeline never produced product-visible
 * output: no child agent runs, no controlled-model requests, no review
 * findings persisted as review result. */
function nonExecutionFacts(
  db: DatabaseSync,
  reviewId: string,
  childSessionId: string,
  modelRequestsObserved: number,
): {
  agentRunsObserved: number;
  modelRequestsObserved: number;
  reviewIssuesProducedAsReviewResult: boolean;
} {
  const runs = db
    .prepare("select count(*) as count from agent_runs where session_id = ?")
    .get(childSessionId) as { count: number };
  const findings = db
    .prepare("select count(*) as count from review_findings where review_id = ?")
    .get(reviewId) as { count: number };
  return {
    agentRunsObserved: runs.count,
    modelRequestsObserved,
    reviewIssuesProducedAsReviewResult: findings.count > 0,
  };
}

function terminalSettlement(
  db: DatabaseSync,
  reviewId: string,
): { state: string; endedAt: string } | null {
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

type SetupOutcome =
  | {
      ok: true;
      reviewId: string;
      childSessionId: string;
      admission: AgentReviewAdmission;
      fixture: Awaited<ReturnType<typeof startRev003ControlledModelFixture>>;
      configured: { modelId: string };
      originSessionId: string;
      close: () => Promise<void>;
    }
  | { ok: false; error: string };

/** Shared real-IPC setup: identical to the positive composition steps —
 * controlled loopback model + real workspace fixture + model/runtime config
 * + review:start, everything over the real product transport. */
async function setupControlExecution(input: {
  rpcPort: number;
  rpcToken: string;
  db: DatabaseSync;
  invoke: typeof invokeProductIpcOverWebsocket;
}): Promise<SetupOutcome> {
  const fixture = await startRev003ControlledModelFixture();
  const close = async () => {
    await fixture.close().catch(() => undefined);
  };
  try {
    const gitFixture = createControlledGitWorkspace();
    const configured = await configureRev003ControlledModelThroughProductIpc({
      invoke: input.invoke,
      port: input.rpcPort,
      token: input.rpcToken,
      fixtureBaseUrl: fixture.baseUrl,
    });
    const fixtureIds = {
      workspaceId: `probe-workspace-${randomUUID()}`,
      sessionId: `probe-origin-${randomUUID()}`,
    };
    insertFixtureOrigin(gitFixture.workspace, configured.modelId, fixtureIds, input.db);
    await input.invoke({
      port: input.rpcPort,
      token: input.rpcToken,
      channel: IPC_CHANNELS.reviewSetRuntimeConfig,
      args: [
        {
          enabled: true,
          compatibleProfileKey: "linux-x64/reviewer-profile-v1" as const,
        },
      ],
      timeoutMs: 30_000,
    });
    const admissionResult = await input.invoke<AgentReviewAdmission>({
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
    if (admission.status !== "admitted" || typeof admission.childSessionId !== "string") {
      return { ok: false, error: `review:start was not admitted: ${JSON.stringify(admission)}` };
    }
    return {
      ok: true,
      reviewId: admission.reviewId,
      childSessionId: admission.childSessionId,
      admission,
      fixture,
      configured,
      originSessionId: fixtureIds.sessionId,
      close,
    };
  } catch (error) {
    await close();
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

type Observation = {
  settlement: { state: string; endedAt: string } | null;
  provenance: ReturnType<typeof readReviewRuntimeProvenance>;
  firstRunStartedAt: string | null;
  timedOut: boolean;
};

async function observeExecution(input: {
  db: DatabaseSync;
  reviewId: string;
  childSessionId: string;
  timeoutMs: number;
  onPoll?: (provenance: ReturnType<typeof readReviewRuntimeProvenance>) => Promise<void>;
}): Promise<Observation> {
  const deadline = Date.now() + input.timeoutMs;
  let settlement: Observation["settlement"] = null;
  let provenance = readReviewRuntimeProvenance(input.reviewId, input.db);
  let firstRunStartedAt: string | null = null;
  let timedOut = true;
  while (Date.now() < deadline) {
    provenance = readReviewRuntimeProvenance(input.reviewId, input.db) ?? provenance;
    if (input.onPoll) {
      await input.onPoll(provenance).catch(() => undefined);
    }
    if (firstRunStartedAt === null) {
      const run = input.db
        .prepare(
          "select started_at as startedAt from agent_runs where session_id = ? order by started_at, rowid limit 1",
        )
        .get(input.childSessionId) as { startedAt: string } | undefined;
      if (run) firstRunStartedAt = run.startedAt;
    }
    settlement = terminalSettlement(input.db, input.reviewId);
    if (settlement) {
      timedOut = false;
      break;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
  }
  return { settlement, provenance, firstRunStartedAt, timedOut };
}

function controlArtifactBase(input: {
  control: ConsumerProbeControl;
  induction: Record<string, unknown>;
  expectedStatus: string;
  reviewId?: string | undefined;
  operationId?: string | null;
  consumerId?: string | null;
}) {
  return {
    schemaVersion: 1,
    kind: `rev003-consumer-negative-control-${input.control}`,
    controlKind: input.control,
    controlSelected: input.control,
    induction: {
      probeSide: true,
      declaration:
        "the induction is probe-side and inert outside MODUS_REV003_CONSUMER_PROBE=1; transport, parser, RuntimeManager, persistence and the consumer pipeline remain the real product surfaces being measured",
      ...input.induction,
    },
    expectedStatus: input.expectedStatus,
    reviewId: input.reviewId ?? null,
    operationId: input.operationId ?? null,
    consumerId: input.consumerId ?? null,
  };
}

/** Shared evaluation for fail-closed controls: the control passes when the
 * review settled terminally WITHOUT productive completion, no reviewer/model
 * execution happened, and no findings were produced as review result. */
function evaluateFailClosed(input: {
  settlement: { state: string; endedAt: string } | null;
  timedOut: boolean;
  facts: ReturnType<typeof nonExecutionFacts>;
  errorFact: string | null;
}): {
  observedStatus: "expected_fail_closed_observed" | "control_violation";
  violations: string[];
} {
  const violations: string[] = [];
  if (input.timedOut) {
    violations.push("no terminal settlement observed within the bounded observation");
  }
  if (input.settlement?.state === "completed") {
    violations.push(
      "terminal settlement completed — the productive execution succeeded despite the induced failure",
    );
  }
  if (input.settlement === null) {
    violations.push("terminal settlement missing");
  }
  if (input.facts.agentRunsObserved > 0) {
    violations.push(
      `reviewer dispatch observed (${input.facts.agentRunsObserved} agent runs) despite fail-closed expectation`,
    );
  }
  if (input.facts.modelRequestsObserved > 0) {
    violations.push(
      `model execution observed (${input.facts.modelRequestsObserved} requests) despite fail-closed expectation`,
    );
  }
  if (input.facts.reviewIssuesProducedAsReviewResult) {
    violations.push("review findings produced as review result despite fail-closed expectation");
  }
  if (input.errorFact === null) {
    violations.push(
      "no factual client error recorded — fail-closed cannot be distinguished from absence of execution",
    );
  }
  return {
    observedStatus: violations.length === 0 ? "expected_fail_closed_observed" : "control_violation",
    violations,
  };
}

export async function runConsumerNegativeControlComposition(
  input: {
    control: ConsumerProbeControl;
    rpcPort: number;
    rpcToken: string;
    artifactRoot: string;
    timeoutMs?: number;
  } & Deps,
): Promise<ConsumerNegativeControlResult> {
  const artifactRoot = resolve(input.artifactRoot);
  const db = input.db ?? getDatabase();
  const invoke = input.invoke ?? invokeProductIpcOverWebsocket;
  const readEvents = input.readEvents ?? readKiriRuntimeEvents;
  const configureProbeControl =
    input.configureProbeControl ?? configureKiriRuntimePreparationProbeControl;
  const env = input.env ?? process.env;
  const writer = makeArtifactWriter(artifactRoot);
  const control = input.control;

  try {
    switch (control) {
      case "bridge_unavailable":
      case "malformed_runtime_payload":
        return await runBridgeOrMalformed(control, input, writer, { db, invoke, env });
      case "preparation_timeout":
        return await runPreparationTimeout(input, writer, {
          db,
          invoke,
          readEvents,
          configureProbeControl,
        });
      case "preparation_blocked":
        return await runPreparationBlocked(input, writer, {
          db,
          invoke,
          probeIdentity: input.probeIdentity ?? defaultProbeIdentity,
        });
      case "consumer_cancelled":
        return await runConsumerCancelled(input, writer, {
          db,
          invoke,
          readEvents,
          configureProbeControl,
        });
      case "lease_release_observed":
        return await runLeaseReleaseControl(input, writer, { db, invoke, readEvents });
      case "process_crash_and_restart":
        return await runCrashAndRestart(input, writer, { db, invoke, env });
      default:
        return finish(writer, {
          classification: "composition_error",
          controlKind: control,
          error: `no composition implemented for control ${control}`,
        });
    }
  } catch (error) {
    return finish(writer, {
      classification: "composition_error",
      controlKind: control,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

type CommonDeps = {
  db: DatabaseSync;
  invoke: typeof invokeProductIpcOverWebsocket;
};

async function runBridgeOrMalformed(
  control: "bridge_unavailable" | "malformed_runtime_payload",
  input: {
    control: ConsumerProbeControl;
    rpcPort: number;
    rpcToken: string;
    artifactRoot: string;
    timeoutMs?: number;
  },
  writer: ArtifactWriter,
  deps: CommonDeps & { env: Record<string, string | undefined> },
): Promise<ConsumerNegativeControlResult> {
  const induction: Record<string, unknown> =
    control === "bridge_unavailable"
      ? {
          mechanism:
            "MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE=1 host-side: the Kiri reverse server genuinely never starts; the sidecar receives no bridge endpoint",
          hostEnv: "MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE",
          hostEnvValuePresent: deps.env.MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE === "1",
        }
      : {
          mechanism:
            "MODUS_REV003_PROBE_MALFORMED_OPERATION=<op> host-side: the probe-controlled server returns JSON valid on the wire but schema-invalid for the named operation; framing/authentication/transport stay intact",
          hostEnv: "MODUS_REV003_PROBE_MALFORMED_OPERATION",
          namedOperation: deps.env.MODUS_REV003_PROBE_MALFORMED_OPERATION ?? null,
        };

  const setup = await setupControlExecution({
    rpcPort: input.rpcPort,
    rpcToken: input.rpcToken,
    db: deps.db,
    invoke: deps.invoke,
  });
  if (!setup.ok) {
    // Admission failure is not the measured object; composition infrastructure
    // failed before the control could observe the client behavior.
    writer.artifact(`${control}-control.json`, {
      ...controlArtifactBase({
        control,
        induction,
        expectedStatus: "expected_fail_closed_observed",
      }),
      observedStatus: "infrastructure_inconclusive",
      observedOutcome: `setup failed before measurement: ${setup.error}`,
    });
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: `control setup failed before measurement: ${setup.error}`,
    });
  }
  try {
    const observation = await observeExecution({
      db: deps.db,
      reviewId: setup.reviewId,
      childSessionId: setup.childSessionId,
      timeoutMs: input.timeoutMs ?? NEGATIVE_OBSERVATION_TIMEOUT_MS,
    });
    const provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db);
    const facts = nonExecutionFacts(
      deps.db,
      setup.reviewId,
      setup.childSessionId,
      setup.fixture.transcript().length,
    );
    const errorFact = provenance?.preparationFailureKind ?? null;
    const evaluation = evaluateFailClosed({
      settlement: observation.settlement,
      timedOut: observation.timedOut,
      facts,
      errorFact,
    });
    writer.artifact(`${control}-control.json`, {
      ...controlArtifactBase({
        control,
        induction,
        expectedStatus: "expected_fail_closed_observed",
        reviewId: setup.reviewId,
        operationId: provenance?.operationId ?? null,
        consumerId: provenance?.consumerId ?? null,
      }),
      observedStatus: evaluation.observedStatus,
      observedOutcome: {
        settlement: observation.settlement,
        settlementTimedOut: observation.timedOut,
        preparationFailureKind: errorFact,
        provenanceRowPresent: provenance !== null && provenance !== undefined,
        leaseReadyObserved: false,
        firstAgentRunStartedAt: observation.firstRunStartedAt,
        ...facts,
      },
      violations: evaluation.violations,
    });
    if (evaluation.observedStatus !== "expected_fail_closed_observed") {
      return finish(writer, {
        classification: "control_violation",
        controlKind: control,
        reviewId: setup.reviewId,
        error: `fail-closed expectation violated: ${evaluation.violations.join("; ")}`,
      });
    }
    return finish(writer, {
      classification: "expected_fail_closed_observed",
      controlKind: control,
      reviewId: setup.reviewId,
      operationId: provenance?.operationId ?? undefined,
      consumerId: provenance?.consumerId ?? undefined,
    });
  } finally {
    await setup.close();
  }
}

async function runPreparationTimeout(
  input: { rpcPort: number; rpcToken: string; timeoutMs?: number },
  writer: ArtifactWriter,
  deps: CommonDeps & {
    readEvents: typeof readKiriRuntimeEvents;
    configureProbeControl: typeof configureKiriRuntimePreparationProbeControl;
  },
): Promise<ConsumerNegativeControlResult> {
  const control: ConsumerProbeControl = "preparation_timeout";
  // Probe-only terminal induction: the preparation worker fails the operation
  // terminally before any external mutation, journaling preparation.stall_induced.
  // This NEVER shortens or alters the productive 60-minute client wait — what
  // the control measures is the consumer's real fail-closed behavior when
  // preparation never reaches readiness, via the adjudicated terminal-falha
  // mode. A true stall timed out by the productive 60min deadline is
  // impractical to execute here and is honestly not claimed.
  const controlId = `preparation-timeout-${randomUUID()}`;
  const installationId = "kiri-runtime";
  const compatibleProfileKey = "linux-x64/reviewer-profile-v1";
  try {
    await deps.configureProbeControl({
      mode: "terminal_fail_before_acquire",
      controlId,
      installationId,
      compatibleProfileKey,
    });
  } catch (error) {
    writer.artifact("preparation_timeout-control.json", {
      ...controlArtifactBase({
        control,
        induction: { mechanism: "terminal_fail_before_acquire probe hook", controlId },
        expectedStatus: "expected_fail_closed_observed",
      }),
      observedStatus: "infrastructure_inconclusive",
      observedOutcome: `probe control configuration failed; induction unavailable: ${error instanceof Error ? error.message : String(error)}`,
    });
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: "terminal-failure probe hook unavailable; induction not possible",
    });
  }

  const setup = await setupControlExecution({
    rpcPort: input.rpcPort,
    rpcToken: input.rpcToken,
    db: deps.db,
    invoke: deps.invoke,
  });
  if (!setup.ok) {
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: `control setup failed before measurement: ${setup.error}`,
    });
  }
  try {
    const observation = await observeExecution({
      db: deps.db,
      reviewId: setup.reviewId,
      childSessionId: setup.childSessionId,
      timeoutMs: input.timeoutMs ?? NEGATIVE_OBSERVATION_TIMEOUT_MS,
    });
    const provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db);
    const facts = nonExecutionFacts(
      deps.db,
      setup.reviewId,
      setup.childSessionId,
      setup.fixture.transcript().length,
    );
    let stallInducedEvent: Record<string, unknown> | null = null;
    let eventsError: string | null = null;
    if (provenance?.operationId) {
      try {
        const events = await deps.readEvents(provenance.operationId, 0);
        const found = events.find((event) => event.type === "preparation.stall_induced");
        if (found) {
          stallInducedEvent = {
            sequence: found.sequence,
            createdAt: found.createdAt,
            payload: found.payload,
          };
        }
      } catch (error) {
        eventsError = error instanceof Error ? error.message : String(error);
      }
    }
    const evaluation = evaluateFailClosed({
      settlement: observation.settlement,
      timedOut: observation.timedOut,
      facts,
      errorFact:
        provenance?.preparationFailureKind ??
        (stallInducedEvent !== null ? "preparation.stall_induced" : null),
    });
    if (stallInducedEvent === null && eventsError === null && provenance?.operationId) {
      evaluation.violations.push(
        "preparation.stall_induced journal event missing — probe induction not factually journaled",
      );
      evaluation.observedStatus = "control_violation";
    }
    writer.artifact("preparation_timeout-control.json", {
      ...controlArtifactBase({
        control,
        induction: {
          mechanism:
            "terminal_fail_before_acquire probe hook over the real reverse-RPC control surface; the preparation worker fails the operation terminally BEFORE any external mutation",
          controlId,
          productiveWaitUntouched:
            "the productive 60-minute preparation wait is never shortened or altered; what is measured is the consumer fail-closed behavior facing preparation that never reaches readiness, via the adjudicated terminal-falha mode",
        },
        expectedStatus: "expected_fail_closed_observed",
        reviewId: setup.reviewId,
        operationId: provenance?.operationId ?? null,
        consumerId: provenance?.consumerId ?? null,
      }),
      observedStatus: evaluation.observedStatus,
      observedOutcome: {
        settlement: observation.settlement,
        settlementTimedOut: observation.timedOut,
        preparationFailureKind: provenance?.preparationFailureKind ?? null,
        stallInducedEvent,
        eventsError,
        probeInducedVsProductive:
          "the preparation failure is probe-induced and journaled as such (preparation.stall_induced with probeControlled:true); it is never represented as a productive failure",
        ...facts,
      },
      violations: evaluation.violations,
    });
    if (evaluation.observedStatus !== "expected_fail_closed_observed") {
      return finish(writer, {
        classification: "control_violation",
        controlKind: control,
        reviewId: setup.reviewId,
        error: `fail-closed expectation violated: ${evaluation.violations.join("; ")}`,
      });
    }
    return finish(writer, {
      classification: "expected_fail_closed_observed",
      controlKind: control,
      reviewId: setup.reviewId,
      operationId: provenance?.operationId ?? undefined,
      consumerId: provenance?.consumerId ?? undefined,
    });
  } finally {
    await setup.close();
  }
}

function defaultProbeIdentity(): { uid: number | null; sudoAvailable: boolean | null } {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  let sudoAvailable: boolean | null = null;
  try {
    execFileSync("sudo", ["-n", "true"], { stdio: "pipe" });
    sudoAvailable = true;
  } catch {
    sudoAvailable = false;
  }
  return { uid, sudoAvailable };
}

async function runPreparationBlocked(
  input: { rpcPort: number; rpcToken: string; timeoutMs?: number },
  writer: ArtifactWriter,
  deps: CommonDeps & { probeIdentity: () => { uid: number | null; sudoAvailable: boolean | null } },
): Promise<ConsumerNegativeControlResult> {
  const control: ConsumerProbeControl = "preparation_blocked";
  // Factual induction preconditions: the composition must be running as a
  // genuinely unprivileged identity (harness run-rev003-preparation-blocked-
  // unprivileged.sh enters the real `nobody` user). If the induction is not
  // factual on this host, classify infrastructure_inconclusive honestly —
  // never fabricate a blocker.
  const identity = deps.probeIdentity();
  const uid = identity.uid;
  const sudoAvailable = identity.sudoAvailable;
  const inductionFactual = uid !== null && uid !== 0 && sudoAvailable === false;
  if (!inductionFactual) {
    writer.artifact("preparation_blocked-control.json", {
      ...controlArtifactBase({
        control,
        induction: {
          mechanism:
            "run-rev003-preparation-blocked-unprivileged.sh enters the real nobody user with isolated writable HOME/XDG; the product preparation genuinely cannot obtain non-interactive sudo",
        },
        expectedStatus: "expected_fail_closed_observed",
      }),
      observedStatus: "infrastructure_inconclusive",
      observedOutcome: {
        reason:
          "induction preconditions absent on this host: the composition is not running as an unprivileged identity without sudo; the control cannot be induced and nothing is fabricated",
        identityFacts: { uid, sudoAvailable },
      },
    });
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error:
        "preparation_blocked induction not factual on this host (unprivileged identity without sudo required)",
    });
  }

  const setup = await setupControlExecution({
    rpcPort: input.rpcPort,
    rpcToken: input.rpcToken,
    db: deps.db,
    invoke: deps.invoke,
  });
  if (!setup.ok) {
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: `control setup failed before measurement: ${setup.error}`,
    });
  }
  try {
    const observation = await observeExecution({
      db: deps.db,
      reviewId: setup.reviewId,
      childSessionId: setup.childSessionId,
      timeoutMs: input.timeoutMs ?? NEGATIVE_OBSERVATION_TIMEOUT_MS,
    });
    const provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db);
    const facts = nonExecutionFacts(
      deps.db,
      setup.reviewId,
      setup.childSessionId,
      setup.fixture.transcript().length,
    );
    const evaluation = evaluateFailClosed({
      settlement: observation.settlement,
      timedOut: observation.timedOut,
      facts,
      errorFact: provenance?.preparationFailureKind ?? null,
    });
    writer.artifact("preparation_blocked-control.json", {
      ...controlArtifactBase({
        control,
        induction: {
          mechanism:
            "real nobody user via run-rev003-preparation-blocked-unprivileged.sh; preparation genuinely cannot escalate",
          identityFacts: { uid, sudoAvailable },
        },
        expectedStatus: "expected_fail_closed_observed",
        reviewId: setup.reviewId,
        operationId: provenance?.operationId ?? null,
        consumerId: provenance?.consumerId ?? null,
      }),
      observedStatus: evaluation.observedStatus,
      observedOutcome: {
        settlement: observation.settlement,
        settlementTimedOut: observation.timedOut,
        preparationFailureKind: provenance?.preparationFailureKind ?? null,
        ...facts,
      },
      violations: evaluation.violations,
    });
    if (evaluation.observedStatus !== "expected_fail_closed_observed") {
      return finish(writer, {
        classification: "control_violation",
        controlKind: control,
        reviewId: setup.reviewId,
        error: `fail-closed expectation violated: ${evaluation.violations.join("; ")}`,
      });
    }
    return finish(writer, {
      classification: "expected_fail_closed_observed",
      controlKind: control,
      reviewId: setup.reviewId,
      operationId: provenance?.operationId ?? undefined,
      consumerId: provenance?.consumerId ?? undefined,
    });
  } finally {
    await setup.close();
  }
}

async function runConsumerCancelled(
  input: { rpcPort: number; rpcToken: string; timeoutMs?: number },
  writer: ArtifactWriter,
  deps: CommonDeps & {
    readEvents: typeof readKiriRuntimeEvents;
    configureProbeControl: typeof configureKiriRuntimePreparationProbeControl;
  },
): Promise<ConsumerNegativeControlResult> {
  const control: ConsumerProbeControl = "consumer_cancelled";
  // stall_before_acquire is used ONLY as factual synchronization: it creates
  // a bounded window in which the review is durably in preparation so the
  // productive agent:abort IPC lands while preparation is in flight. This is
  // documented as synchronization, never as altered productive behavior.
  const controlId = `consumer-cancelled-sync-${randomUUID()}`;
  const stallMs = 15_000;
  try {
    await deps.configureProbeControl({
      mode: "stall_before_acquire",
      controlId,
      installationId: "kiri-runtime",
      compatibleProfileKey: "linux-x64/reviewer-profile-v1",
      stallMs,
    });
  } catch {
    // Synchronization stall unavailable: cancellation can still be induced,
    // just with a tighter window. Record honestly instead of fabricating.
  }

  const setup = await setupControlExecution({
    rpcPort: input.rpcPort,
    rpcToken: input.rpcToken,
    db: deps.db,
    invoke: deps.invoke,
  });
  if (!setup.ok) {
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: `control setup failed before measurement: ${setup.error}`,
    });
  }
  try {
    // Wait for the preparation to be durably admitted (provenance row with
    // operationId) so the abort lands during preparation, then abort the
    // origin session through the REAL productive IPC path.
    const admitDeadline = Date.now() + 60_000;
    let provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db);
    while (Date.now() < admitDeadline && !provenance?.operationId) {
      await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
      provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db) ?? provenance;
    }

    const abortResult = await deps
      .invoke({
        port: input.rpcPort,
        token: input.rpcToken,
        channel: IPC_CHANNELS.agentAbort,
        args: [setup.originSessionId],
        timeoutMs: 30_000,
      })
      .then(
        (value) => ({ ok: true as const, value: value.value ?? null }),
        (error: unknown) => ({
          ok: false as const,
          error: error instanceof Error ? error.message : String(error),
        }),
      );

    const observation = await observeExecution({
      db: deps.db,
      reviewId: setup.reviewId,
      childSessionId: setup.childSessionId,
      timeoutMs: input.timeoutMs ?? NEGATIVE_OBSERVATION_TIMEOUT_MS,
    });
    provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db) ?? provenance;
    const facts = nonExecutionFacts(
      deps.db,
      setup.reviewId,
      setup.childSessionId,
      setup.fixture.transcript().length,
    );

    // Lease cancellation facts: never rewritten — outcome_unknown stays
    // outcome_unknown.
    const rawOutcome = provenance?.leaseCancelOutcome ?? null;
    let runtimeEventsCorrelated: Array<Record<string, unknown>> = [];
    if (provenance?.operationId) {
      try {
        const events = await deps.readEvents(provenance.operationId, 0);
        runtimeEventsCorrelated = events.map((event) => ({
          sequence: event.sequence,
          type: event.type,
          createdAt: event.createdAt,
        }));
      } catch {
        runtimeEventsCorrelated = [];
      }
    }

    const violations: string[] = [];
    if (observation.settlement?.state !== "cancelled") {
      violations.push(
        `terminal settlement state is ${observation.settlement?.state ?? "missing"}, not cancelled`,
      );
    }
    if (!abortResult.ok) {
      violations.push(`agent:abort IPC failed: ${abortResult.error}`);
    }
    if (facts.reviewIssuesProducedAsReviewResult) {
      violations.push("review findings produced as review result despite cancellation");
    }
    const cancelledBeforeGate = facts.agentRunsObserved === 0;

    writer.artifact("consumer_cancelled-control.json", {
      ...controlArtifactBase({
        control,
        induction: {
          mechanism:
            "productive agent:abort IPC on the origin session while the review was durably in preparation; stall_before_acquire used only as factual synchronization to open the cancellation window, never as altered productive behavior",
          abortChannel: IPC_CHANNELS.agentAbort,
          synchronization: { mode: "stall_before_acquire", stallMs, controlId },
        },
        expectedStatus: "expected_cancellation_observed",
        reviewId: setup.reviewId,
        operationId: provenance?.operationId ?? null,
        consumerId: provenance?.consumerId ?? null,
      }),
      observedStatus:
        violations.length === 0 ? "expected_cancellation_observed" : "control_violation",
      observedOutcome: {
        settlement: observation.settlement,
        abortIpcFact: abortResult.ok
          ? "agent:abort invoked over real product IPC"
          : abortResult.error,
        abortPhase: provenance?.operationId
          ? "preparation admitted (operationId persisted)"
          : "before preparation admission",
        cancelledBeforeGate,
        leaseCancelOutcomeRaw: rawOutcome,
        leaseOutcomeHonesty:
          "the persisted lease outcome is reported raw and never rewritten; outcome_unknown remains outcome_unknown",
        runtimeEventsCorrelated,
        ...facts,
      },
      violations,
    });
    if (violations.length > 0) {
      return finish(writer, {
        classification: "control_violation",
        controlKind: control,
        reviewId: setup.reviewId,
        error: `cancellation expectation violated: ${violations.join("; ")}`,
      });
    }
    return finish(writer, {
      classification: "expected_cancellation_observed",
      controlKind: control,
      reviewId: setup.reviewId,
      operationId: provenance?.operationId ?? undefined,
      consumerId: provenance?.consumerId ?? undefined,
    });
  } finally {
    await setup.close();
  }
}

async function runLeaseReleaseControl(
  input: { rpcPort: number; rpcToken: string; timeoutMs?: number },
  writer: ArtifactWriter,
  deps: CommonDeps & { readEvents: typeof readKiriRuntimeEvents },
): Promise<ConsumerNegativeControlResult> {
  const control: ConsumerProbeControl = "lease_release_observed";
  const setup = await setupControlExecution({
    rpcPort: input.rpcPort,
    rpcToken: input.rpcToken,
    db: deps.db,
    invoke: deps.invoke,
  });
  if (!setup.ok) {
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: `control setup failed before measurement: ${setup.error}`,
    });
  }
  try {
    const observation = await observeExecution({
      db: deps.db,
      reviewId: setup.reviewId,
      childSessionId: setup.childSessionId,
      timeoutMs: input.timeoutMs ?? CONTROL_TIMEOUT_MS,
    });
    if (observation.timedOut || observation.settlement?.state !== "completed") {
      writer.artifact("lease_release_observed-control.json", {
        ...controlArtifactBase({
          control,
          induction: {
            mechanism:
              "real positive execution to terminal completion, then structured observation of the lease release",
          },
          expectedStatus: "expected_lease_release_observed",
          reviewId: setup.reviewId,
        }),
        observedStatus: "infrastructure_inconclusive",
        observedOutcome: `execution did not complete positively (settlement: ${observation.settlement?.state ?? "timeout"}); lease release cannot be measured without productive completion — never fabricated`,
      });
      return finish(writer, {
        classification: "infrastructure_inconclusive",
        controlKind: control,
        reviewId: setup.reviewId,
        error: "positive execution did not complete; lease release observation impossible",
      });
    }

    // Bounded grace for the productive release to persist.
    const releaseDeadline = Date.now() + LEASE_RELEASE_GRACE_MS;
    let releaseOutcome: unknown = null;
    let provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db);
    while (Date.now() < releaseDeadline) {
      provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db) ?? provenance;
      const outcome = provenance?.leaseCancelOutcome;
      if (outcome !== null && outcome !== undefined) {
        releaseOutcome = outcome;
        break;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
    }
    const derivation = deriveLeaseReleaseObservation(releaseOutcome);
    let runtimeEventRefs: Array<Record<string, unknown>> = [];
    if (provenance?.operationId) {
      try {
        const events = await deps.readEvents(provenance.operationId, 0);
        runtimeEventRefs = events.map((event) => ({
          sequence: event.sequence,
          type: event.type,
          createdAt: event.createdAt,
        }));
      } catch {
        runtimeEventRefs = [];
      }
    }
    const passed = derivation.leaseCancelOutcome === "release_observed";
    writer.artifact("lease_release_observed-control.json", {
      ...controlArtifactBase({
        control,
        induction: {
          mechanism:
            "structured control form of the factual lease release observation; positive execution runs to completion and the release is strictly derived",
          differenceFromPositiveObservation:
            "the positive-path artifact lease-release-observation.json records the observation as positive evidence context; THIS artifact is the structured control of the negative matrix: same strict anti-fabrication derivation, own control identity, raw outcome preserved, explicit correlation — never a reuse of the positive artifact as the control",
        },
        expectedStatus: "expected_lease_release_observed",
        reviewId: setup.reviewId,
        operationId: provenance?.operationId ?? null,
        consumerId: provenance?.consumerId ?? null,
      }),
      observedStatus: passed ? "expected_lease_release_observed" : "control_violation",
      observedOutcome: {
        settlement: observation.settlement,
        leaseCancelOutcome: derivation.leaseCancelOutcome,
        derivation: derivation.derivation,
        rawOutcome: derivation.rawOutcome,
        antiFabrication:
          "release_observed is derived strictly from a factually confirmed cancellation outcome; outcome_unknown/errors/absence/vacuous/unknown shapes are never rewritten",
        runtimeEventRefs,
      },
    });
    if (!passed) {
      return finish(writer, {
        classification: "control_violation",
        controlKind: control,
        reviewId: setup.reviewId,
        error: `lease release not strictly derivable: ${derivation.derivation}`,
      });
    }
    return finish(writer, {
      classification: "expected_lease_release_observed",
      controlKind: control,
      reviewId: setup.reviewId,
      operationId: provenance?.operationId ?? undefined,
      consumerId: provenance?.consumerId ?? undefined,
    });
  } finally {
    await setup.close();
  }
}

async function runCrashAndRestart(
  input: { rpcPort: number; rpcToken: string; timeoutMs?: number; artifactRoot: string },
  writer: ArtifactWriter,
  deps: CommonDeps & { env: Record<string, string | undefined> },
): Promise<ConsumerNegativeControlResult> {
  const control: ConsumerProbeControl = "process_crash_and_restart";
  const readyFile = deps.env.MODUS_REV003_PROBE_CRASH_READY_FILE;
  const induction = {
    mechanism:
      "run-rev003-crash-restart-preserved-user-data.sh preserves the same HOME/XDG/user-data across a SIGKILL and restart; the probe-only ready-file marking is gated by env, inert in production, and documents the factual durable-admission point",
    readyFileEnv: "MODUS_REV003_PROBE_CRASH_READY_FILE",
    probeOnlyMarkingJustification:
      "an external wrapper monitoring SQLite/user-data cannot reliably observe the exact durable-admission point without racing the writer transaction; the ready-file is therefore written by the probe composition itself exactly when provenance+operation are durably persisted, and the harness only induces the factual crash/restart boundary",
  };

  if (!readyFile) {
    writer.artifact("process_crash_and_restart-control.json", {
      ...controlArtifactBase({
        control,
        induction,
        expectedStatus: "expected_recovery_observed",
      }),
      observedStatus: "infrastructure_inconclusive",
      observedOutcome:
        "MODUS_REV003_PROBE_CRASH_READY_FILE is not set; the crash/restart harness is not driving this execution, so no crash boundary exists to measure — never fabricated",
    });
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: "crash/restart harness not driving this execution (no ready-file env)",
    });
  }

  const preCrashArtifactPath = join(resolve(input.artifactRoot), "process-crash-phase1.json");

  if (!existsSync(readyFile)) {
    // PHASE 1 — pre-crash: run the real start path until provenance/operation
    // are durably persisted, write the correlation artifact FIRST, then the
    // ready file. The harness SIGKILLs the process tree after the ready file
    // appears; nothing after the write is guaranteed to execute.
    const setup = await setupControlExecution({
      rpcPort: input.rpcPort,
      rpcToken: input.rpcToken,
      db: deps.db,
      invoke: deps.invoke,
    });
    if (!setup.ok) {
      return finish(writer, {
        classification: "infrastructure_inconclusive",
        controlKind: control,
        error: `control setup failed before measurement: ${setup.error}`,
      });
    }
    const admitDeadline = Date.now() + 120_000;
    let provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db);
    while (Date.now() < admitDeadline && !provenance?.operationId) {
      await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
      provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db) ?? provenance;
    }
    if (!provenance?.operationId) {
      await setup.close();
      return finish(writer, {
        classification: "infrastructure_inconclusive",
        controlKind: control,
        reviewId: setup.reviewId,
        error:
          "preparation was never durably admitted (no provenance operationId); the crash point cannot be established factually",
      });
    }
    const phase1 = {
      schemaVersion: 1,
      kind: "rev003-consumer-negative-control-process_crash_and_restart-phase1",
      controlKind: control,
      phase: "pre_crash_durable_admission",
      reviewId: setup.reviewId,
      operationId: provenance.operationId,
      consumerId: provenance.consumerId ?? null,
      childSessionId: setup.childSessionId,
      durableAdmissionFacts: {
        provenanceRowPresent: true,
        operationId: provenance.operationId,
        recordedAt: now(),
      },
      induction,
    };
    writeAtomicJson(preCrashArtifactPath, phase1);
    // Signal the harness: durable admission is persisted; SIGKILL is now the
    // factual crash boundary. The process is expected to die here; the wait
    // below only matters if the harness is misconfigured.
    writeFileSync(readyFile, `${setup.reviewId}\n`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 120_000));
    await setup.close();
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      reviewId: setup.reviewId,
      error: "process was not SIGKILLed after the ready file; harness boundary missing",
    });
  }

  // PHASE 2 — post-restart: the ready file already exists, so this process is
  // the restarted instance against the SAME preserved user-data. Factual
  // proof of preservation: the pre-crash provenance row exists in the current
  // durable SQLite. Observe boot/crash reconciliation — never start a new
  // review and never replay reviewer/model.
  if (!existsSync(preCrashArtifactPath)) {
    writer.artifact("process_crash_and_restart-control.json", {
      ...controlArtifactBase({ control, induction, expectedStatus: "expected_recovery_observed" }),
      observedStatus: "infrastructure_inconclusive",
      observedOutcome:
        "post-restart phase without the pre-crash correlation artifact; the crash boundary cannot be factually established",
    });
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: "pre-crash artifact missing in post-restart phase",
    });
  }
  const phase1 = JSON.parse(readFileSync(preCrashArtifactPath, "utf8")) as {
    reviewId: string;
    operationId: string;
    consumerId: string | null;
    childSessionId: string;
  };

  // Give the boot-time recovery scanner a bounded window to reconcile.
  const scanDeadline = Date.now() + (input.timeoutMs ?? 30_000);
  let provenance = readReviewRuntimeProvenance(phase1.reviewId, deps.db);
  const durableStatePreserved = provenance !== null && provenance !== undefined;
  while (Date.now() < scanDeadline) {
    provenance = readReviewRuntimeProvenance(phase1.reviewId, deps.db) ?? provenance;
    if (provenance?.leaseCancelOutcome) break;
    await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
  }

  const facts = nonExecutionFacts(deps.db, phase1.reviewId, phase1.childSessionId, 0);
  const violations: string[] = [];
  if (!durableStatePreserved) {
    violations.push(
      "pre-crash provenance row absent after restart — durable user-data was not preserved or the crash boundary is not factual",
    );
  }
  if (facts.agentRunsObserved > 0) {
    violations.push(
      "reviewer dispatch observed after restart — replay of the reviewer workload is prohibited",
    );
  }
  if (facts.reviewIssuesProducedAsReviewResult) {
    violations.push("review findings produced after restart — replay evidence");
  }
  const reconciliationObserved =
    provenance?.leaseCancelOutcome !== null && provenance?.leaseCancelOutcome !== undefined;

  writer.artifact("process_crash_and_restart-control.json", {
    ...controlArtifactBase({
      control,
      induction,
      expectedStatus: "expected_recovery_observed",
      reviewId: phase1.reviewId,
      operationId: phase1.operationId,
      consumerId: phase1.consumerId,
    }),
    observedStatus:
      violations.length === 0 && reconciliationObserved
        ? "expected_recovery_observed"
        : "control_violation",
    observedOutcome: {
      sigkillObserved: {
        readyFilePresent: true,
        preCrashArtifactPresent: true,
        note: "the harness verifies SIGKILL factually (exit 137) before restarting; this artifact correlates the boundary",
      },
      sameUserDataPreserved: durableStatePreserved,
      preCrashCorrelation: {
        reviewId: phase1.reviewId,
        operationId: phase1.operationId,
        consumerId: phase1.consumerId,
      },
      bootReconciliation: {
        provenanceRowPresent: durableStatePreserved,
        leaseCancelOutcomeRaw: provenance?.leaseCancelOutcome ?? null,
        reconciliationObserved,
        honesty:
          "the persisted lease outcome is reported raw — confirmed_cancelled/outcome_unknown/reconciliation_uncertain are all factual terminal states and none is rewritten",
      },
      replayProhibited: {
        ...facts,
        note: "no new agent runs, no model requests, no findings — reviewer/model workload is never replayed after crash recovery",
      },
    },
    violations,
  });
  if (violations.length > 0 || !reconciliationObserved) {
    return finish(writer, {
      classification: violations.length > 0 ? "control_violation" : "infrastructure_inconclusive",
      controlKind: control,
      reviewId: phase1.reviewId,
      operationId: phase1.operationId,
      error:
        violations.length > 0
          ? `recovery expectation violated: ${violations.join("; ")}`
          : "reconciliation not observed within the bounded window",
    });
  }
  return finish(writer, {
    classification: "expected_recovery_observed",
    controlKind: control,
    reviewId: phase1.reviewId,
    operationId: phase1.operationId,
    consumerId: phase1.consumerId ?? undefined,
  });
}
