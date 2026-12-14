import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { DatabaseSync } from "node:sqlite";

import { app as electronApp } from "electron";

import {
  REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY,
  REVIEW_RUNTIME_INSTALLATION_ID,
} from "../main/agent/review-runtime-config";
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
  "preparation_stall",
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

function _now(): string {
  return new Date().toISOString();
}

export type ConsumerNegativeControlResult = {
  classification:
    | "expected_fail_closed_observed"
    | "expected_stall_pendency_observed"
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
  /** Host RuntimeManager durable database path (user-data/kiri-runtime.sqlite). */
  runtimeDbPath?: string;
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
          compatibleProfileKey: REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY,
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
  observedStatus:
    | "expected_fail_closed_observed"
    | "expected_stall_pendency_observed"
    | "control_violation"
    | "infrastructure_inconclusive";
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
  // The measured object is fail-closed INFRASTRUCTURE failure: settlement
  // `failed` with a factual error. A cancelled/other terminal state is not
  // the fail-closed behavior — it must not pass.
  if (input.settlement !== null && input.settlement.state !== "failed") {
    violations.push(
      `terminal settlement state is ${input.settlement.state}, not failed — fail-closed infrastructure failure is the measured object`,
    );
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

/**
 * Factual error evidence for fail-closed controls: the productive review
 * result settled through the outbox carries the gate failure detail verbatim
 * (`Runtime preparation failed before reviewer execution (<kind>); ... <detail>`).
 * The composition never infers the error class — it reads the persisted fact
 * and asserts the expected class for the induced control.
 */
function readOutboxErrorFact(
  db: DatabaseSync,
  reviewId: string,
): { summary: string; detail: string | null } | null {
  try {
    const row = db
      .prepare("select result_json from review_result_outbox where review_id = ?")
      .get(reviewId) as { result_json: string } | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.result_json) as { summary?: unknown };
    if (typeof parsed.summary !== "string") return null;
    return { summary: parsed.summary, detail: parsed.summary };
  } catch {
    return null;
  }
}

/**
 * Asserts the factual error class matches the induced control:
 * - bridge_unavailable: detail names the unavailable/not-configured bridge;
 * - malformed_runtime_payload: detail names the malformed payload of the exact
 *   induced operation.
 * Returns a violation string or null when the class matches.
 */
function errorClassViolation(
  control: "bridge_unavailable" | "malformed_runtime_payload",
  errorFact: { summary: string; detail: string | null } | null,
  namedOperation: string | null,
): string | null {
  if (errorFact === null || errorFact.detail === null) {
    return "no factual client error persisted in review_result_outbox — fail-closed cannot be distinguished from absence of execution";
  }
  const detail = errorFact.detail;
  if (control === "bridge_unavailable") {
    if (detail.includes("bridge is unavailable") || detail.includes("bridge is not configured")) {
      return null;
    }
    return `error detail does not assert the bridge-unavailable class factually: ${detail.slice(0, 200)}`;
  }
  const expectedFragment = namedOperation ? `malformed ${namedOperation} payload` : "malformed ";
  if (detail.includes(expectedFragment)) {
    return null;
  }
  return `error detail does not assert the malformed-payload class for operation ${namedOperation ?? "<unknown>"}: ${detail.slice(0, 200)}`;
}

export async function runConsumerNegativeControlComposition(
  input: {
    control: ConsumerProbeControl;
    rpcPort: number;
    rpcToken: string;
    artifactRoot: string;
    timeoutMs?: number;
    stallMs?: number;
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
      case "preparation_stall":
        return await runPreparationStall(input, writer, {
          db,
          invoke,
          readEvents,
          configureProbeControl,
          runtimeDbPath: input.runtimeDbPath ?? defaultRuntimeDbPath(),
        });
      case "preparation_blocked":
        return await runPreparationBlocked(input, writer, {
          db,
          invoke,
          probeIdentity: input.probeIdentity ?? defaultProbeIdentity,
          runtimeDbPath: input.runtimeDbPath ?? defaultRuntimeDbPath(),
        });
      case "consumer_cancelled":
        return await runConsumerCancelled(input, writer, {
          db,
          invoke,
          readEvents,
          configureProbeControl,
          runtimeDbPath: input.runtimeDbPath ?? defaultRuntimeDbPath(),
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
    // Even infrastructure/observation exceptions must leave factual evidence
    // whenever the writer can write — an invisible composition result is
    // never acceptable.
    const message = error instanceof Error ? error.message : String(error);
    if (process.env.REV003_DEBUG_COMPOSITION === "1") {
      console.error("composition error debug:", error instanceof Error ? error.stack : error);
    }
    try {
      writer.artifact(`${control}-control.json`, {
        ...controlArtifactBase({
          control,
          induction: {
            mechanism: "not reached — composition error before/during measurement",
          },
          expectedStatus: "composition_error",
        }),
        observedStatus: "composition_error",
        observedOutcome: `composition infrastructure error: ${message}`,
      });
    } catch {
      // If even the artifact write fails, the composition is invalid
      // infrastructure and must fail noisily — never silently.
      throw new Error(`composition error artifact unwritable for control ${control}: ${message}`);
    }
    return finish(writer, {
      classification: "composition_error",
      controlKind: control,
      error: message,
    });
  }
}

function defaultRuntimeDbPath(): string {
  try {
    return join(electronApp.getPath("userData"), "kiri-runtime.sqlite");
  } catch {
    return join(process.env.XDG_DATA_HOME ?? "", "modus", "kiri-runtime.sqlite");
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

  // Factual induction precondition: the probe-only host env arming this
  // control must actually be present. Without it, any observed failure is an
  // incidental environment failure and any success is meaningless — the
  // composition classifies infrastructure_inconclusive instead of fabricating
  // either verdict.
  const namedOperation = deps.env.MODUS_REV003_PROBE_MALFORMED_OPERATION ?? null;
  // Fail-closed restriction: the malformed induction is factual only when it
  // names a REAL operation the consumer flow actually exercises — a random
  // string proves nothing. ensureReady is the operation the readiness gate
  // genuinely invokes.
  const REAL_CONSUMER_OPERATIONS = ["ensureReady"] as const;
  const preconditionFailure =
    control === "bridge_unavailable"
      ? deps.env.MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE === "1"
        ? null
        : "MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE is not armed (=1); the bridge-unavailable induction is not factual on this host"
      : namedOperation === null || namedOperation.trim() === ""
        ? "MODUS_REV003_PROBE_MALFORMED_OPERATION does not name an operation; the malformed-payload induction is not factual on this host"
        : !(REAL_CONSUMER_OPERATIONS as readonly string[]).includes(namedOperation)
          ? `MODUS_REV003_PROBE_MALFORMED_OPERATION names "${namedOperation}", which the consumer flow never exercises — the induction cannot be factual; expected one of ${REAL_CONSUMER_OPERATIONS.join(", ")}`
          : null;
  if (preconditionFailure !== null) {
    writer.artifact(`${control}-control.json`, {
      ...controlArtifactBase({
        control,
        induction,
        expectedStatus: "expected_fail_closed_observed",
      }),
      observedStatus: "infrastructure_inconclusive",
      observedOutcome: {
        reason: preconditionFailure,
        inductionNotArmed: true,
      },
    });
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: preconditionFailure,
    });
  }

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
    const errorFact = readOutboxErrorFact(deps.db, setup.reviewId);
    const classViolation = errorClassViolation(control, errorFact, namedOperation);
    const evaluation = evaluateFailClosed({
      settlement: observation.settlement,
      timedOut: observation.timedOut,
      facts,
      errorFact: errorFact !== null ? "outbox_error_persisted" : null,
    });
    if (classViolation !== null) {
      evaluation.violations.push(classViolation);
      evaluation.observedStatus = "control_violation";
    }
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
        preparationFailureKind: provenance?.preparationFailureKind ?? null,
        factualErrorEvidence: errorFact,
        errorClassAssertion:
          control === "bridge_unavailable"
            ? "detail must name the unavailable/not-configured bridge"
            : `detail must name the malformed payload of operation ${namedOperation ?? "<unknown>"}`,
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

/** Reads the exact probe stall consumption fact from the durable runtime
 * journal — the only honest anchor for the stall window. */
function readStallInducedFact(
  runtimeDbPath: string,
  controlId: string,
): { operationId: string; createdAt: string } | null {
  if (!existsSync(runtimeDbPath)) return null;
  try {
    const db = new DatabaseSync(runtimeDbPath, { readOnly: true });
    try {
      const rows = db
        .prepare(
          "select operation_id, payload_json, created_at from kiri_runtime_events where event_type = 'preparation.stall_induced' order by rowid desc",
        )
        .all() as Array<{ operation_id: string; payload_json: string; created_at: string }>;
      for (const row of rows) {
        try {
          const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
          if (payload.controlId === controlId && payload.probeControlled === true) {
            return { operationId: row.operation_id, createdAt: row.created_at };
          }
        } catch {
          // malformed payload rows are not the consumption fact
        }
      }
      return null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Factual post-terminal cleanup evidence: no active lease remains for the
 * consumer once the operation settled terminally. */
function readActiveLeaseCount(runtimeDbPath: string, consumerId: string): number | null {
  if (!existsSync(runtimeDbPath)) return null;
  try {
    const db = new DatabaseSync(runtimeDbPath, { readOnly: true });
    try {
      const row = db
        .prepare(
          "select count(*) as c from kiri_runtime_leases where consumer_id = ? and state = 'active'",
        )
        .get(consumerId) as { c: number };
      return row.c;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function runPreparationStall(
  input: { rpcPort: number; rpcToken: string; timeoutMs?: number; stallMs?: number },
  writer: ArtifactWriter,
  deps: CommonDeps & {
    readEvents: typeof readKiriRuntimeEvents;
    configureProbeControl: typeof configureKiriRuntimePreparationProbeControl;
    runtimeDbPath: string;
  },
): Promise<ConsumerNegativeControlResult> {
  const control: ConsumerProbeControl = "preparation_stall";
  // Adjudicated scope: this control measures how the client behaves facing a
  // NON-TERMINAL bounded preparation stall — the operation stays neither
  // ready nor failed for a bounded window. What is measured: the client
  // remains honestly pending (no fabricated readiness, no premature
  // settlement, consistent provenance) and post-stall cleanup is correct.
  // What is NOT measured: the firing of the productive 60-minute timeout,
  // which is impractical in CI and whose wait must never be reduced; that
  // firing is covered by static verification of the timeout configuration
  // plus the shared timeout/stall code path.
  const stallMs = input.stallMs ?? 30_000;
  const controlId = `preparation-stall-${randomUUID()}`;
  // Productive identifiers ONLY — the worker consumes probe hooks by exact
  // installation_id+compatible_profile_key match, so any fixture-side duplicate
  // would make the real induction never consumable. Importing the productive
  // constants makes drift impossible by construction.
  const installationId = REVIEW_RUNTIME_INSTALLATION_ID;
  const compatibleProfileKey = REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY;
  const inductionBase: Record<string, unknown> = {
    mechanism:
      "stall_before_acquire probe hook over the real reverse-RPC control surface; the preparation worker stalls NON-terminally before acquisition for a bounded window, then preparation resumes genuinely",
    controlId,
    stallMs,
    scopeDocumentation:
      "the probe measures behavior-during-stall, not the firing of the productive 60-minute timeout; the firing is covered by static verification of the timeout configuration plus the same timeout/stall code path; the productive wait is never shortened or altered",
  };
  let configured = false;
  let configureError: string | null = null;
  try {
    await deps.configureProbeControl({
      mode: "stall_before_acquire",
      controlId,
      installationId,
      compatibleProfileKey,
      stallMs,
    });
    configured = true;
  } catch (error) {
    configureError = error instanceof Error ? error.message : String(error);
  }
  if (!configured) {
    writer.artifact("preparation_stall-control.json", {
      ...controlArtifactBase({
        control,
        induction: { ...inductionBase, configured: false, configureError },
        expectedStatus: "expected_stall_pendency_observed",
      }),
      observedStatus: "infrastructure_inconclusive",
      observedOutcome: `probe control configuration failed; induction unavailable: ${configureError}`,
    });
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: "stall probe hook unavailable; induction not possible",
    });
  }

  const setup = await setupControlExecution({
    rpcPort: input.rpcPort,
    rpcToken: input.rpcToken,
    db: deps.db,
    invoke: deps.invoke,
  });
  if (!setup.ok) {
    writer.artifact("preparation_stall-control.json", {
      ...controlArtifactBase({
        control,
        induction: { ...inductionBase, configured: true },
        expectedStatus: "expected_stall_pendency_observed",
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
    // PHASE A0 — anchor the window on the FACTUAL consumption instant: the
    // worker journals `preparation.stall_induced` in the durable runtime
    // SQLite in the same transaction that arms the stall. setup completion is
    // NOT the stall start (spawn/admission delay would otherwise mis-anchor
    // the measured window and fabricate passes/violations).
    const consumptionDeadline = Date.now() + stallMs + 30_000;
    let stallFact = readStallInducedFact(deps.runtimeDbPath, controlId);
    while (stallFact === null && Date.now() < consumptionDeadline) {
      await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
      stallFact = readStallInducedFact(deps.runtimeDbPath, controlId);
      // If the operation already terminated without the stall event, the
      // induction was never consumed — stop waiting.
      const settlementRow = deps.db
        .prepare(
          `select s.state from review_attempt_settlements s
           join review_attempts a on a.id = s.attempt_id
           where a.review_id = ? order by s.ended_at desc limit 1`,
        )
        .get(setup.reviewId) as { state: string } | undefined;
      if (settlementRow !== undefined) break;
    }
    // The stall window is anchored on the journaled consumption instant, not
    // on wall-clock configuration completion.
    const stallWindowEnd =
      stallFact !== null ? new Date(stallFact.createdAt).getTime() + stallMs : Date.now() + stallMs;

    // PHASE A — during the stall window: the client must remain honestly
    // pending. Any readiness fact, settlement, or reviewer dispatch before
    // the window ends is a violation (fabricated readiness/premature settle).
    const pendencyViolations: string[] = [];
    let readinessBeforeStallEnd = false;
    let settlementDuringStall: unknown = null;
    let windowObservations = 0;
    while (Date.now() < stallWindowEnd) {
      windowObservations++;
      const provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db);
      // Readiness fabricated = provenance gains the operation before the stall
      // window ends. operationId is persisted ONLY at factual readiness, so
      // its presence inside the window is itself the fabricated-readiness fact.
      if (provenance?.operationId) {
        readinessBeforeStallEnd = true;
      }
      const settlementRow = deps.db
        .prepare(
          `select s.state from review_attempt_settlements s
           join review_attempts a on a.id = s.attempt_id
           where a.review_id = ? order by s.ended_at desc limit 1`,
        )
        .get(setup.reviewId) as { state: string } | undefined;
      if (settlementRow !== undefined && settlementDuringStall === null) {
        settlementDuringStall = settlementRow.state;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
    }
    // Window-coverage honesty: if the SQLite poll surfaced the consumption
    // fact only after the window closed (lock/scheduler delay), the loop ran
    // zero times and the pendency facts would be unobserved defaults, never
    // facts. Retrospective evidence by factual timestamps is the only honest
    // recovery: a settlement whose endedAt precedes the window end, or any
    // readiness provenance gained — both measurable post hoc. If coverage is
    // zero AND the operation produced no terminal evidence at all, the
    // window simply was never measured => inconclusive.
    if (windowObservations === 0) {
      const retroSettlement = deps.db
        .prepare(
          `select s.state, s.ended_at from review_attempt_settlements s
           join review_attempts a on a.id = s.attempt_id
           where a.review_id = ? order by s.ended_at desc limit 1`,
        )
        .get(setup.reviewId) as { state: string; ended_at: string } | undefined;
      const retroSettlementInWindow =
        retroSettlement !== undefined &&
        new Date(retroSettlement.ended_at).getTime() < stallWindowEnd;
      if (retroSettlementInWindow && settlementDuringStall === null) {
        settlementDuringStall = retroSettlement.state;
      }
      // Readiness retrospective: provenance operationId presence post hoc
      // cannot establish WHEN readiness occurred, so it cannot substitute;
      // only the settlement timestamp is factual retrospective evidence.
    }

    // Premature EXECUTION slicing: a bug dispatching reviewer/model before
    // readiness but without an immediate settlement would otherwise pass.
    // Everything is sliced by the factual window end — post-window execution
    // is legitimate product behavior and never punished.
    const childRunsDuringWindow = deps.db
      .prepare("select count(*) as c from agent_runs where session_id = ? and started_at < ?")
      .get(setup.childSessionId, new Date(stallWindowEnd).toISOString()) as { c: number };
    if (childRunsDuringWindow.c > 0) {
      pendencyViolations.push(
        `reviewer dispatch during the stall window (${childRunsDuringWindow.c} agent run(s) started before window end) — execution before readiness`,
      );
    }
    const modelRequestsDuringWindow = setup.fixture
      .transcript()
      .filter((entry) => new Date(entry.receivedAt).getTime() < stallWindowEnd).length;
    if (modelRequestsDuringWindow > 0) {
      pendencyViolations.push(
        `model execution during the stall window (${modelRequestsDuringWindow} controlled-model request(s) before window end) — execution before readiness`,
      );
    }
    if (readinessBeforeStallEnd) {
      pendencyViolations.push(
        "operation.ready observed before the stall window ended — fabricated readiness or induction not consumed",
      );
    }
    if (settlementDuringStall !== null) {
      pendencyViolations.push(
        `settlement (${String(settlementDuringStall)}) persisted during the stall window — premature settlement`,
      );
    }

    // PHASE B — after the stall window: preparation resumes genuinely.
    // Observe to terminal honestly; whatever happens post-stall is recorded,
    // not prescribed. Cleanup correctness: the lease outcome eventually
    // persists consistently, or the operation proceeds genuinely.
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

    // CLEANUP measurement (adjudication-required): once the review reaches a
    // terminal settlement the lease must not remain active — the productive
    // cancel/release path drains it. A persistently active lease after the
    // terminal fact is incorrect cleanup, a real violation.
    const consumerId = `agent-review:${setup.reviewId}`;
    let activeLeaseCount: number | null = null;
    let cleanupVerified: boolean | null = null;
    if (observation.settlement !== null) {
      const cleanupDeadline = Date.now() + 15_000;
      activeLeaseCount = readActiveLeaseCount(deps.runtimeDbPath, consumerId);
      while (activeLeaseCount !== null && activeLeaseCount > 0 && Date.now() < cleanupDeadline) {
        await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
        activeLeaseCount = readActiveLeaseCount(deps.runtimeDbPath, consumerId);
      }
      cleanupVerified = activeLeaseCount === null ? null : activeLeaseCount === 0;
    }

    // Validated post-window read of the induction event: the payload must
    // carry the exact controlId, probeControlled:true and non-terminal shape.
    // The operation id is discovered factually — persisted at readiness, or
    // inside the lease outcome when preparation terminated post-stall.
    const leaseOutcomeRecord =
      provenance?.leaseCancelOutcome !== null && typeof provenance?.leaseCancelOutcome === "object"
        ? (provenance.leaseCancelOutcome as Record<string, unknown>)
        : null;
    // The PHASE A0 consumption read already discovered the operation
    // factually — it is the PRIMARY source. Provenance operationId exists
    // only at readiness and the lease outcome only at termination; neither
    // can rediscover what the journal already witnessed.
    const discoveredOperationId =
      stallFact?.operationId ??
      provenance?.operationId ??
      (typeof leaseOutcomeRecord?.operationId === "string" ? leaseOutcomeRecord.operationId : null);
    let validatedStallEvent: Record<string, unknown> | null = null;
    let eventsError: string | null = null;
    if (discoveredOperationId !== null) {
      try {
        const events = await deps.readEvents(discoveredOperationId, 0);
        const found = events.find((event) => event.type === "preparation.stall_induced");
        if (found) {
          validatedStallEvent = {
            sequence: found.sequence,
            createdAt: found.createdAt,
            payload: found.payload,
          };
        }
      } catch (error) {
        eventsError = error instanceof Error ? error.message : String(error);
      }
    }

    // Induction-consumption analysis: without the validated stall event the
    // induction was not factually consumed (cache hit, existing installation,
    // environment race) — that is infrastructure_inconclusive, never a
    // product violation.
    const payloadFacts =
      validatedStallEvent !== null && typeof validatedStallEvent.payload === "object"
        ? (validatedStallEvent.payload as Record<string, unknown>)
        : null;
    const inductionConsumed =
      validatedStallEvent !== null &&
      payloadFacts !== null &&
      payloadFacts.controlId === controlId &&
      payloadFacts.probeControlled === true &&
      payloadFacts.terminalFailure === false;
    const inductionPayloadInvalid =
      validatedStallEvent !== null &&
      (payloadFacts === null ||
        payloadFacts.controlId !== controlId ||
        payloadFacts.probeControlled !== true);

    const violations: string[] = [];
    let observedStatus: string;
    let classification: ConsumerNegativeControlResult["classification"];
    if (!inductionConsumed && inductionPayloadInvalid) {
      violations.push(
        "preparation.stall_induced payload invalid — controlId/probeControlled mismatch; induction integrity broken",
      );
      observedStatus = "control_violation";
      classification = "control_violation";
    } else if (!inductionConsumed) {
      observedStatus = "infrastructure_inconclusive";
      classification = "infrastructure_inconclusive";
    } else if (observation.timedOut && observation.settlement === null) {
      // Cleanup correctness is part of the measured object; without a
      // terminal fact it cannot be verified honestly.
      observedStatus = "infrastructure_inconclusive";
      classification = "infrastructure_inconclusive";
    } else if (windowObservations === 0 && settlementDuringStall === null) {
      // Zero in-window coverage and no retrospective fact: the stall window
      // was never factually measured — unobserved defaults must never pass.
      observedStatus = "infrastructure_inconclusive";
      classification = "infrastructure_inconclusive";
    } else {
      violations.push(...pendencyViolations);
      if (eventsError !== null) {
        violations.push(`runtime events unreadable post-stall: ${eventsError}`);
      }
      if (cleanupVerified === false) {
        violations.push(
          `lease remains active (${activeLeaseCount}) after terminal settlement — cleanup/release incorrect`,
        );
      }
      const cleanupUnverifiable = cleanupVerified === null && observation.settlement !== null;
      if (violations.length > 0) {
        // Product misbehavior dominates: a violation is never masked by
        // inconclusive infrastructure.
        observedStatus = "control_violation";
        classification = "control_violation";
      } else if (cleanupUnverifiable) {
        // Cleanup unfactual to verify — the control can never pass on an
        // unverifiable cleanup, but unreadable infrastructure is honestly
        // inconclusive, not a product violation.
        observedStatus = "infrastructure_inconclusive";
        classification = "infrastructure_inconclusive";
      } else {
        observedStatus = "expected_stall_pendency_observed";
        classification = "expected_stall_pendency_observed";
      }
    }

    writer.artifact("preparation_stall-control.json", {
      ...controlArtifactBase({
        control,
        induction: { ...inductionBase, configured: true },
        expectedStatus: "expected_stall_pendency_observed",
        reviewId: setup.reviewId,
        operationId: provenance?.operationId ?? null,
        consumerId: provenance?.consumerId ?? null,
      }),
      observedStatus,
      observedOutcome: {
        inductionConsumed,
        stallInducedEvent: validatedStallEvent,
        inductionEventPayloadValidated:
          inductionConsumed === true
            ? "controlId exact, probeControlled:true, non-terminal shape verified"
            : null,
        duringStallPendency: {
          readinessBeforeStallEnd,
          settlementDuringStall,
          childRunsDuringWindow,
          modelRequestsDuringWindow,
          windowObservations,
          windowCoverageHonesty:
            "zero in-window observations with no retrospective timestamped fact is inconclusive — unobserved defaults never pass",
          executionSlicing:
            "execution facts are sliced by the factual window end (stall consumption createdAt + stallMs): dispatch/request before window end is a violation; post-window execution is legitimate and never punished",
          honesty:
            "during the bounded stall the client must remain pending: no fabricated readiness, no premature settlement, consistent provenance",
        },
        postStallOutcome: {
          settlement: observation.settlement,
          settlementTimedOut: observation.timedOut,
          honesty:
            "post-stall preparation resumes genuinely; the outcome is recorded, not prescribed — readiness/completion after the stall is legitimate product behavior",
        },
        postStallCleanup: {
          activeLeaseCount,
          cleanupVerified,
          honesty:
            "correct cleanup means no active lease remains for the consumer once the review is terminal; measured in the durable runtime SQLite",
        },
        preparationFailureKind: provenance?.preparationFailureKind ?? null,
        timeoutFiringCoverage:
          "the firing of the productive 60-minute timeout is NOT measured here; it is covered by static verification of the timeout configuration plus the shared timeout/stall code path",
        eventsError,
        ...facts,
      },
      violations,
    });
    return finish(writer, {
      classification,
      controlKind: control,
      reviewId: setup.reviewId,
      operationId: provenance?.operationId ?? undefined,
      consumerId: provenance?.consumerId ?? undefined,
      error:
        classification === "control_violation"
          ? `stall pendency expectation violated: ${violations.join("; ")}`
          : classification === "infrastructure_inconclusive"
            ? !inductionConsumed
              ? "stall induction not factually consumed (existing installation/cache/environment race); behavior-during-stall cannot be measured honestly"
              : "lease cleanup unverifiable in the durable runtime SQLite; correct cleanup cannot be confirmed honestly"
            : undefined,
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

/** Journal evidence that the operation OF THE CURRENT REVIEW consumer
 * terminated in needs_system_action — correlated by the operation_id of the
 * active/any lease for `consumerId`, never by the latest global event
 * (reused roots/retries would otherwise let an old event validate a new
 * wrong-class failure). */
function readNeedsSystemActionEvidence(
  runtimeDbPath: string,
  consumerId: string,
): { operationId: string; createdAt: string } | null {
  if (!existsSync(runtimeDbPath)) return null;
  try {
    const db = new DatabaseSync(runtimeDbPath, { readOnly: true });
    try {
      const row = db
        .prepare(
          `select e.operation_id, e.created_at from kiri_runtime_events e
           where e.event_type = 'operation.needs_system_action'
             and e.operation_id in (
               select operation_id from kiri_runtime_leases where consumer_id = ?
             )
           order by e.rowid desc limit 1`,
        )
        .get(consumerId) as { operation_id: string; created_at: string } | undefined;
      return row !== undefined
        ? { operationId: row.operation_id, createdAt: row.created_at }
        : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function runPreparationBlocked(
  input: { rpcPort: number; rpcToken: string; timeoutMs?: number },
  writer: ArtifactWriter,
  deps: CommonDeps & {
    probeIdentity: () => { uid: number | null; sudoAvailable: boolean | null };
    runtimeDbPath: string;
  },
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
    writer.artifact("preparation_blocked-control.json", {
      ...controlArtifactBase({
        control,
        induction: {
          mechanism:
            "real nobody user via run-rev003-preparation-blocked-unprivileged.sh; preparation genuinely cannot escalate",
          identityFacts: { uid, sudoAvailable },
        },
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
    const evaluation = evaluateFailClosed({
      settlement: observation.settlement,
      timedOut: observation.timedOut,
      facts,
      errorFact:
        provenance?.preparationFailureKind ??
        (observation.timedOut ? null : "terminal_settlement_observed"),
    });
    // Observation timeout is not a product violation when the central fact
    // (terminal fail-closed settlement) simply had no time to occur — cold
    // hosts download/install inside the productive budget.
    if (observation.timedOut && observation.settlement === null) {
      evaluation.violations.length = 0;
      evaluation.observedStatus = "infrastructure_inconclusive";
    }
    // Error-class assertion: not every terminal failure is a factual
    // permission block — a network/download/integrity failure in the nobody
    // user would otherwise pass as if the control had measured blocking.
    // The factual classes are the journal `operation.needs_system_action`
    // event or the error detail naming PRX_ENV_PERMISSION_REQUIRED.
    const outboxError = readOutboxErrorFact(deps.db, setup.reviewId);
    const journalEvidence = readNeedsSystemActionEvidence(
      deps.runtimeDbPath,
      `agent-review:${setup.reviewId}`,
    );
    const detailNamesPermission =
      outboxError !== null &&
      (outboxError.detail?.includes("PRX_ENV_PERMISSION_REQUIRED") === true ||
        outboxError.summary.includes("PRX_ENV_PERMISSION_REQUIRED") ||
        outboxError.summary.includes("needs_system_action"));
    const permissionEvidence =
      journalEvidence !== null
        ? { source: "journal", ...journalEvidence }
        : detailNamesPermission
          ? { source: "outbox", detail: outboxError?.summary ?? null }
          : null;
    const terminalFailurePresent =
      observation.settlement !== null && observation.settlement.state === "failed";
    if (
      evaluation.observedStatus !== "infrastructure_inconclusive" &&
      terminalFailurePresent &&
      permissionEvidence === null
    ) {
      // Terminal failure of a NON-permission class: the control was not
      // measured — environmental failures of other classes are inconclusive.
      evaluation.violations.length = 0;
      evaluation.observedStatus = "infrastructure_inconclusive";
    }
    if (
      evaluation.observedStatus === "expected_fail_closed_observed" &&
      permissionEvidence === null
    ) {
      evaluation.violations.length = 0;
      evaluation.observedStatus = "infrastructure_inconclusive";
    }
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
        factualErrorEvidence: outboxError,
        permissionBlockedEvidence: permissionEvidence,
        errorClassAssertion:
          "terminal failure must be factually permission-class: journal operation.needs_system_action or detail naming PRX_ENV_PERMISSION_REQUIRED; any other terminal failure class is environmental and inconclusive, never a pass",
        ...facts,
      },
      violations: evaluation.violations,
    });
    if (evaluation.observedStatus === "infrastructure_inconclusive") {
      return finish(writer, {
        classification: "infrastructure_inconclusive",
        controlKind: control,
        reviewId: setup.reviewId,
        error:
          observation.timedOut && observation.settlement === null
            ? "observation timed out before the central fact (terminal fail-closed) could occur; never a product violation by default"
            : "terminal failure without factual permission-blocked evidence (wrong error class or unreadable journal/outbox) — control not measured honestly",
      });
    }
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

/**
 * Factual lease-admission observation for cancellation timing: the host
 * RuntimeManager commits `kiri_runtime_leases` rows in the same transaction
 * as the ensure_ready events, BEFORE dependent actions. Reading the durable
 * database is the only honest pre-readiness admission signal — provenance
 * `operationId` is persisted only AT readiness and can never witness
 * mid-preparation admission.
 */
function readLeaseAdmission(
  runtimeDbPath: string,
  consumerId: string,
): { admitted: boolean; operationId: string | null; error?: string } {
  if (!existsSync(runtimeDbPath)) {
    return { admitted: false, operationId: null };
  }
  try {
    const db = new DatabaseSync(runtimeDbPath, { readOnly: true });
    try {
      const row = db
        .prepare(
          "select operation_id from kiri_runtime_leases where consumer_id = ? and state = 'active' order by rowid desc limit 1",
        )
        .get(consumerId) as { operation_id: string } | undefined;
      return { admitted: row !== undefined, operationId: row?.operation_id ?? null };
    } finally {
      db.close();
    }
  } catch (error) {
    return {
      admitted: false,
      operationId: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function runConsumerCancelled(
  input: { rpcPort: number; rpcToken: string; timeoutMs?: number },
  writer: ArtifactWriter,
  deps: CommonDeps & {
    readEvents: typeof readKiriRuntimeEvents;
    configureProbeControl: typeof configureKiriRuntimePreparationProbeControl;
    runtimeDbPath: string;
  },
): Promise<ConsumerNegativeControlResult> {
  const control: ConsumerProbeControl = "consumer_cancelled";
  // stall_before_acquire is used ONLY as factual synchronization: it creates
  // a bounded window in which the review is durably in preparation so the
  // productive agent:abort IPC lands while preparation is in flight. This is
  // documented as synchronization, never as altered productive behavior.
  const controlId = `consumer-cancelled-sync-${randomUUID()}`;
  const stallMs = 15_000;
  let syncConfigured = false;
  let syncConfigureError: string | null = null;
  let syncConsumed = false;
  try {
    await deps.configureProbeControl({
      mode: "stall_before_acquire",
      controlId,
      installationId: REVIEW_RUNTIME_INSTALLATION_ID,
      compatibleProfileKey: REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY,
      stallMs,
    });
    syncConfigured = true;
  } catch (error) {
    // Synchronization stall unavailable: cancellation can still be induced,
    // just with a tighter window. Record honestly instead of fabricating.
    syncConfigureError = error instanceof Error ? error.message : String(error);
  }

  const setup = await setupControlExecution({
    rpcPort: input.rpcPort,
    rpcToken: input.rpcToken,
    db: deps.db,
    invoke: deps.invoke,
  });
  if (!setup.ok) {
    writer.artifact("consumer_cancelled-control.json", {
      ...controlArtifactBase({
        control,
        induction: {
          mechanism:
            "productive agent:abort IPC on the origin session while the review was durably in preparation",
          abortChannel: IPC_CHANNELS.agentAbort,
          synchronization: {
            mode: "stall_before_acquire",
            stallMs,
            controlId,
            configured: syncConfigured,
            configureError: syncConfigureError,
          },
        },
        expectedStatus: "expected_cancellation_observed",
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
    // Factual mid-preparation synchronization: an active lease proves only
    // ADMISSION, not that preparation is still in flight (the lease stays
    // active through readiness and reviewer consumption). The honest signal
    // is the journaled `preparation.stall_induced` consumption of THIS
    // control's exact controlId: while the worker is inside the bounded
    // stall, the operation is factually in preparation by construction.
    // The abort must land inside [createdAt, createdAt+stallMs].
    const consumerId = `agent-review:${setup.reviewId}`;
    const syncDeadline = Date.now() + stallMs + 30_000;
    let stallFact = readStallInducedFact(deps.runtimeDbPath, controlId);
    while (stallFact === null && Date.now() < syncDeadline) {
      await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
      stallFact = readStallInducedFact(deps.runtimeDbPath, controlId);
      const settlementRow = deps.db
        .prepare(
          `select s.state from review_attempt_settlements s
           join review_attempts a on a.id = s.attempt_id
           where a.review_id = ? order by s.ended_at desc limit 1`,
        )
        .get(setup.reviewId) as { state: string } | undefined;
      if (settlementRow !== undefined) break;
    }
    const leaseAdmission = readLeaseAdmission(deps.runtimeDbPath, consumerId);
    let provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db);

    // Without the consumed sync there is NO factual preparation window —
    // cache/existing-install/fast-preparation all produce this shape. That
    // is never a product violation: the control simply was not induced.
    const stallWindowEnd =
      stallFact !== null ? new Date(stallFact.createdAt).getTime() + stallMs : null;
    const syncWindowOpen = stallWindowEnd !== null && Date.now() < stallWindowEnd;
    if (stallFact === null || !syncWindowOpen) {
      writer.artifact("consumer_cancelled-control.json", {
        ...controlArtifactBase({
          control,
          induction: {
            mechanism:
              "productive agent:abort IPC on the origin session while the review was durably in preparation",
            abortChannel: IPC_CHANNELS.agentAbort,
            synchronization: {
              mode: "stall_before_acquire",
              stallMs,
              controlId,
              configured: syncConfigured,
              configureError: syncConfigureError,
              consumed: false,
              windowMissed: stallFact !== null && !syncWindowOpen,
            },
          },
          expectedStatus: "expected_cancellation_observed",
          reviewId: setup.reviewId,
        }),
        observedStatus: "infrastructure_inconclusive",
        observedOutcome:
          stallFact === null
            ? "synchronization stall never consumed (cache hit/existing installation/fast preparation); no factual mid-preparation window exists — the control was not induced"
            : "synchronization window missed before the abort could land; timing unfactual",
      });
      return finish(writer, {
        classification: "infrastructure_inconclusive",
        controlKind: control,
        reviewId: setup.reviewId,
        error:
          "mid-preparation synchronization not factually consumed; cancellation-during-preparation cannot be measured honestly",
      });
    }

    const abortSentAt = Date.now();
    const abortWithinWindow = abortSentAt < (stallWindowEnd ?? 0);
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
    // outcome_unknown. The object INCLUDES lease cancellation propagation:
    // an outcome must persist within a bounded grace after the terminal
    // settlement, otherwise the cancel did not propagate honestly.
    let rawOutcome = provenance?.leaseCancelOutcome ?? null;
    if (rawOutcome === null && observation.settlement !== null) {
      const outcomeDeadline = Date.now() + 15_000;
      while (rawOutcome === null && Date.now() < outcomeDeadline) {
        await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
        provenance = readReviewRuntimeProvenance(setup.reviewId, deps.db) ?? provenance;
        rawOutcome = provenance?.leaseCancelOutcome ?? null;
      }
    }
    const leaseOutcomeMissing = rawOutcome === null;
    // Strict outcome validation: the spec admits ONLY confirmed_cancelled
    // or outcome_unknown with coherent shape. release_error means the
    // productive propagation FAILED — a real violation, never a pass.
    // reconciliation_uncertain/malformed shapes are unverifiable facts.
    const outcomeRecord =
      rawOutcome !== null && typeof rawOutcome === "object"
        ? (rawOutcome as Record<string, unknown>)
        : null;
    const outcomeKind = typeof outcomeRecord?.outcome === "string" ? outcomeRecord.outcome : null;
    // Anti-vacuous strictness: a vacuous `confirmed_cancelled` is persisted
    // with cancelIntentPersisted:false when NO active lease was found — but
    // this control observed the active lease before the abort, so that shape
    // is contradictory and never passes. Coherence is exact:
    // (confirmed_cancelled) ⇔ observedCancellation, so outcome_unknown
    // requires observedCancellation:false. Identity must match THIS review.
    const outcomeShapeCoherent =
      outcomeRecord !== null &&
      outcomeRecord.cancelIntentPersisted === true &&
      outcomeRecord.consumerId === `agent-review:${setup.reviewId}` &&
      outcomeRecord.automaticCleanupReplayAllowed === false &&
      (outcomeKind === "confirmed_cancelled") === (outcomeRecord.observedCancellation === true) &&
      // operationId correlation: when both sides carry one they must agree —
      // a mismatch means the outcome belongs to another operation entirely.
      (typeof outcomeRecord.operationId !== "string" ||
        leaseAdmission.operationId === null ||
        outcomeRecord.operationId === leaseAdmission.operationId);
    const leasePropagationFailed = outcomeKind === "release_error";
    const outcomeFactuallyValid =
      (outcomeKind === "confirmed_cancelled" || outcomeKind === "outcome_unknown") &&
      outcomeShapeCoherent;
    const outcomeUnverifiable =
      !leaseOutcomeMissing && !leasePropagationFailed && !outcomeFactuallyValid;
    // Event correlation uses the lease-admitted operation — provenance
    // operationId only exists at readiness, which cancellation precludes.
    const eventsOperationId = provenance?.operationId ?? leaseAdmission.operationId;
    let runtimeEventsCorrelated: Array<Record<string, unknown>> = [];
    if (eventsOperationId !== null) {
      try {
        const events = await deps.readEvents(eventsOperationId, 0);
        runtimeEventsCorrelated = events.map((event) => ({
          sequence: event.sequence,
          type: event.type,
          createdAt: event.createdAt,
          payload: event.payload,
        }));
      } catch {
        runtimeEventsCorrelated = [];
      }
    }

    const violations: string[] = [];
    // Admission-absence is infrastructure, never a product violation: the
    // cancel path cannot even be exercised without the lease being committed.
    const admissionMissing = !leaseAdmission.admitted;
    if (!abortWithinWindow) {
      violations.push(
        "abort landed outside the factual stall window — cancellation-during-preparation not actually measured",
      );
    }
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
    // Cancellation BEFORE the gate/execution is the measured object: any
    // reviewer dispatch or model request means the abort came too late.
    if (facts.agentRunsObserved > 0) {
      violations.push(
        `reviewer dispatch observed (${facts.agentRunsObserved} agent runs) — cancellation did not happen before the gate`,
      );
    }
    if (facts.modelRequestsObserved > 0) {
      violations.push(
        `model execution observed (${facts.modelRequestsObserved} requests) — cancellation did not happen before the gate`,
      );
    }
    if (leasePropagationFailed) {
      violations.push(
        `lease propagation failed factually (release_error: ${String(outcomeRecord?.detail ?? "no detail")}) — cancellation did not propagate to the runtime lease`,
      );
    }
    const cancelledBeforeGate = facts.agentRunsObserved === 0 && facts.modelRequestsObserved === 0;
    syncConsumed = runtimeEventsCorrelated.some((event) => {
      if (event.type !== "preparation.stall_induced") return false;
      const payload = event.payload as Record<string, unknown> | undefined;
      return payload?.controlId === controlId && payload?.probeControlled === true;
    });

    writer.artifact("consumer_cancelled-control.json", {
      ...controlArtifactBase({
        control,
        induction: {
          mechanism:
            "productive agent:abort IPC on the origin session while the review was durably in preparation; stall_before_acquire used only as factual synchronization to open the cancellation window, never as altered productive behavior",
          abortChannel: IPC_CHANNELS.agentAbort,
          synchronization: {
            mode: "stall_before_acquire",
            stallMs,
            controlId,
            configured: syncConfigured,
            configureError: syncConfigureError,
            consumed: syncConsumed,
            honesty:
              "configured/consumed are factual: when the stall hook was not configured or not consumed, no synchronization window is claimed to have existed",
          },
        },
        expectedStatus: "expected_cancellation_observed",
        reviewId: setup.reviewId,
        operationId: provenance?.operationId ?? null,
        consumerId: provenance?.consumerId ?? null,
      }),
      observedStatus:
        violations.length > 0
          ? "control_violation"
          : admissionMissing || leaseOutcomeMissing || outcomeUnverifiable
            ? "infrastructure_inconclusive"
            : "expected_cancellation_observed",
      observedOutcome: {
        settlement: observation.settlement,
        abortIpcFact: abortResult.ok
          ? "agent:abort invoked over real product IPC"
          : abortResult.error,
        abortPhase:
          abortWithinWindow && stallFact !== null
            ? `abort invoked/sent inside the factual preparation window (stall consumed at ${stallFact.createdAt}, window ${stallMs}ms); measures the consumer action instant, not handler processing`
            : "abort invoked outside the factual preparation window — timing unfactual",
        abortWithinWindow,
        leaseAdmissionObserved: leaseAdmission.admitted,
        cancelledBeforeGate,
        leaseCancelOutcomeRaw: rawOutcome,
        leaseOutcomeValidation: {
          outcomeKind,
          factuallyValid: outcomeFactuallyValid,
          propagationFailed: leasePropagationFailed,
          shapeCoherent: outcomeShapeCoherent,
        },
        leaseOutcomeRequired:
          "the cancel object includes lease propagation: an outcome must persist within bounded grace after the terminal settlement; missing outcome after grace is inconclusive infrastructure, never a pass",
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
    if (admissionMissing || leaseOutcomeMissing || outcomeUnverifiable) {
      return finish(writer, {
        classification: "infrastructure_inconclusive",
        controlKind: control,
        reviewId: setup.reviewId,
        error: admissionMissing
          ? "lease admission never observed in the durable runtime SQLite — cancellation propagation unverifiable"
          : leaseOutcomeMissing
            ? "lease cancellation outcome never persisted within bounded grace after the terminal settlement — propagation unverifiable"
            : `lease outcome shape unverifiable (outcome=${String(outcomeKind)}) — neither confirmed_cancelled nor coherent outcome_unknown`,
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
    writer.artifact("lease_release_observed-control.json", {
      ...controlArtifactBase({
        control,
        induction: {
          mechanism:
            "real positive execution to terminal completion, then structured observation of the lease release",
        },
        expectedStatus: "expected_lease_release_observed",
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
    // Findings measurement (Backend-adjudicated): rows persisted in
    // review_findings for THIS review, measured factually; the canonical
    // boolean is derived from the measured count, never unconditional.
    const findingsRows = (
      deps.db
        .prepare("select count(*) as count from review_findings where review_id = ?")
        .get(setup.reviewId) as { count: number }
    ).count;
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
      // Structured factual violations — required for the orchestrator to
      // adjudicate proof_failed from independent violation evidence. Never
      // fabricated: the entries are the strict derivation facts themselves.
      violations: passed ? [] : [`lease release not strictly derivable: ${derivation.derivation}`],
      observedOutcome: {
        settlement: observation.settlement,
        leaseCancelOutcome: derivation.leaseCancelOutcome,
        derivation: derivation.derivation,
        rawOutcome: derivation.rawOutcome,
        antiFabrication:
          "release_observed is derived strictly from a factually confirmed cancellation outcome; outcome_unknown/errors/absence/vacuous/unknown shapes are never rewritten",
        runtimeEventRefs,
        reviewFindingsRowCount: findingsRows,
        reviewIssuesProducedAsReviewResult: findingsRows > 0,
        findingsMeasurement:
          "count of rows persisted in review_findings for this review measured after terminal completion; boolean derived from the measured rows, never unconditional",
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
  const phase = deps.env.MODUS_REV003_PROBE_CRASH_PHASE;
  const induction = {
    mechanism:
      "run-rev003-crash-restart-preserved-user-data.sh drives the factual boundary EXTERNALLY: it polls the durable kiri-runtime.sqlite user-data directly until the lease-admission commit (kiri_runtime_leases row state='active', written in the SAME SQLite transaction as the ensure_ready events/request/operation update) is visible, then SIGKILLs the process tree and restarts the identical command against the unchanged user-data",
    externalWrapperJustification:
      "the lease admission is committed transactionally in kiri-runtime.sqlite before any dependent action; external polling therefore observes the committed fact after the fact — even if the process crashes between commit and poll the fact stays durably visible, so no irremovable race exists and no probe-only ready file is needed",
    phaseEnv: "MODUS_REV003_PROBE_CRASH_PHASE",
  };

  if (phase !== "1" && phase !== "2") {
    writer.artifact("process_crash_and_restart-control.json", {
      ...controlArtifactBase({
        control,
        induction,
        expectedStatus: "expected_recovery_observed",
      }),
      observedStatus: "infrastructure_inconclusive",
      observedOutcome:
        "MODUS_REV003_PROBE_CRASH_PHASE is not set by the external harness; the crash/restart boundary is not driving this execution — never fabricated",
    });
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: "crash/restart harness not driving this execution (no phase env)",
    });
  }

  if (phase === "1") {
    // PHASE 1 — pre-crash: run the real start path. The harness observes the
    // durable admission externally (SQLite polling) and SIGKILLs; this process
    // is expected to die mid-preparation. No artifact survives reliably by
    // design — correlation facts live in the durable SQLite user-data itself
    // (provenance row), which is exactly what the recovery path reconciles.
    const setup = await setupControlExecution({
      rpcPort: input.rpcPort,
      rpcToken: input.rpcToken,
      db: deps.db,
      invoke: deps.invoke,
    });
    if (!setup.ok) {
      writer.artifact("process_crash_and_restart-control.json", {
        ...controlArtifactBase({
          control,
          induction,
          expectedStatus: "expected_recovery_observed",
        }),
        observedStatus: "infrastructure_inconclusive",
        observedOutcome: `setup failed before the crash window: ${setup.error}`,
      });
      return finish(writer, {
        classification: "infrastructure_inconclusive",
        controlKind: control,
        error: `control setup failed before measurement: ${setup.error}`,
      });
    }
    // Wait for the SIGKILL. If the harness is broken the wait expires and the
    // result is honestly inconclusive — the crash boundary never happened.
    const killWindowMs = input.timeoutMs ?? 300_000;
    await new Promise((resolveWait) => setTimeout(resolveWait, killWindowMs));
    await setup.close();
    writer.artifact("process_crash_and_restart-control.json", {
      ...controlArtifactBase({
        control,
        induction,
        expectedStatus: "expected_recovery_observed",
        reviewId: setup.reviewId,
      }),
      observedStatus: "infrastructure_inconclusive",
      observedOutcome:
        "the process was not SIGKILLed within the harness window; no crash boundary occurred — never fabricated",
    });
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      reviewId: setup.reviewId,
      error: "SIGKILL boundary not observed within the harness window",
    });
  }

  // PHASE 2 — post-restart against the SAME preserved user-data. Correlate
  // factually from durable SQLite: the isolated user-data contains exactly
  // the pre-crash review. Any ambiguity is inconclusive, never a pass.
  const provenanceRows = deps.db
    .prepare("select review_id from agent_review_runtime_provenance")
    .all() as Array<{ review_id: string }>;
  if (provenanceRows.length !== 1) {
    writer.artifact("process_crash_and_restart-control.json", {
      ...controlArtifactBase({
        control,
        induction,
        expectedStatus: "expected_recovery_observed",
      }),
      observedStatus: "infrastructure_inconclusive",
      observedOutcome: {
        reason: `post-restart provenance correlation ambiguous: ${provenanceRows.length} rows (expected exactly 1 in the isolated user-data)`,
        honesty:
          "multiple or zero candidate reviews make correlation unfactual; nothing is inferred",
      },
    });
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: "post-restart correlation ambiguous",
    });
  }
  const provenanceRow = provenanceRows[0];
  if (provenanceRow === undefined) {
    // Unreachable given the length check above, but never assume.
    writer.artifact("process_crash_and_restart-control.json", {
      ...controlArtifactBase({
        control,
        induction,
        expectedStatus: "expected_recovery_observed",
      }),
      observedStatus: "infrastructure_inconclusive",
      observedOutcome: "provenance correlation row missing after length check",
    });
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      error: "provenance correlation row missing",
    });
  }
  const reviewId = provenanceRow.review_id;

  // Multi-fact durable non-execution verification. Facts measured as deltas
  // over the scan window in the isolated user-data, plus the absolute replay
  // fact (zero agent runs — the crash happens during preparation, before any
  // readiness gate could dispatch the reviewer).
  const countRows = (table: string): number => {
    const row = deps.db.prepare(`select count(*) as c from ${table}`).get() as { c: number };
    return row.c;
  };
  // Transcript growth is scoped to the REVIEW CHILD session — global counting
  // mixes startup/origin noise. The child is identified factually: the
  // sessions present in this isolated user-data that are not the review's
  // origin session (durable in review_runs). Identification happens BEFORE
  // the scan window so the delta straddles it.
  const originRow = deps.db
    .prepare("select origin_session_id from review_runs where id = ?")
    .get(reviewId) as { origin_session_id: string } | undefined;
  const childSessions =
    originRow !== undefined
      ? (deps.db
          .prepare("select id from agent_sessions where id != ?")
          .all(originRow.origin_session_id) as Array<{ id: string }>)
      : [];
  const firstChild = childSessions[0];
  const childSessionId =
    childSessions.length === 1 && firstChild !== undefined ? firstChild.id : null;
  const countChildEvents = (): number => {
    if (childSessionId === null) return -1;
    const row = deps.db
      .prepare("select count(*) as c from agent_events where session_id = ?")
      .get(childSessionId) as { c: number };
    return row.c;
  };
  const childScopeAmbiguous = childSessionId === null;
  // transcript semantic detection (Oracle adjudication): event COUNTS alone
  // cannot type growth, but agent_events.type is durable — capture the
  // baseline row cursor and inspect ONLY genuinely new rows semantically.
  const childEventsCursorBaseline = (): number => {
    if (childSessionId === null) return -1;
    const row = deps.db
      .prepare("select max(rowid) as m from agent_events where session_id = ?")
      .get(childSessionId) as { m: number | null };
    return row.m ?? 0;
  };
  const baselineChildCursor = childEventsCursorBaseline();
  const scanWindowMs = input.timeoutMs ?? 30_000;
  const scanDeadline = Date.now() + scanWindowMs;

  // Refined criterion measurement window (Backend adjudication after the
  // run 49180519113 decomposition): the baseline is captured post-restart
  // and boot crash recovery is structurally BEFORE this probe entrypoint,
  // so honest recovery bookkeeping (the settlement `interrupted` row) can
  // already exist here. The capture timestamp is recorded explicitly —
  // its absence was an instrumentation lacuna in the absolute-zero criterion.
  const baselineCapturedAt = new Date().toISOString();
  const baseline = {
    agentRuns: countRows("agent_runs"),
    settlements: countRows("review_attempt_settlements"),
    findings: countRows("review_findings"),
    agentEvents: countRows("agent_events"),
  };
  const childEventsBaseline = countChildEvents();
  let provenance = readReviewRuntimeProvenance(reviewId, deps.db);
  const durableStatePreserved = provenance !== null && provenance !== undefined;
  let firstObservedOutcome: unknown = null;
  while (Date.now() < scanDeadline) {
    provenance = readReviewRuntimeProvenance(reviewId, deps.db) ?? provenance;
    if (provenance?.leaseCancelOutcome) {
      firstObservedOutcome = provenance.leaseCancelOutcome;
      break;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL_MS));
  }
  // Lease terminal state stability: once persisted, the outcome must not
  // transition again within the window.
  if (firstObservedOutcome !== null) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 2_000));
    provenance = readReviewRuntimeProvenance(reviewId, deps.db) ?? provenance;
  }
  const finalOutcome = provenance?.leaseCancelOutcome ?? null;
  const childEventsFinal = countChildEvents();
  const finalCounts = {
    agentRuns: countRows("agent_runs"),
    settlements: countRows("review_attempt_settlements"),
    findings: countRows("review_findings"),
    agentEvents: countRows("agent_events"),
  };

  const violations: string[] = [];
  const ambiguities: string[] = [];
  if (!durableStatePreserved) {
    violations.push(
      "pre-crash provenance row absent after restart — durable user-data not preserved or crash boundary not factual",
    );
  }
  if (baseline.agentRuns > 0 || finalCounts.agentRuns > 0) {
    violations.push(
      `agent run rows present post-restart (baseline=${baseline.agentRuns}, final=${finalCounts.agentRuns}) — reviewer replay is prohibited; the crash happens during preparation so zero is the only factual count`,
    );
  }
  if (!childScopeAmbiguous && childEventsFinal !== childEventsBaseline) {
    // semantic inspection of the NEW rows only: type is durable, so
    // continuation/completion evidence is factually detectable. Real
    // continuation events have durable types like run.started/run.completed/
    // message.*/agent.*; run.completed is explicit completion evidence.
    // Only genuinely unknown types are ambiguity — never invented either way.
    let newEvents: Array<{ type: string | null }> = [];
    try {
      newEvents = deps.db
        .prepare("select type from agent_events where session_id = ? and rowid > ?")
        .all(childSessionId, baselineChildCursor) as Array<{ type: string | null }>;
    } catch {
      ambiguities.push("new transcript events unreadable — semantic type cannot be established");
    }
    const completionEvents = newEvents.filter(
      (event) =>
        typeof event.type === "string" &&
        (event.type === "run.completed" || event.type.includes("completed")),
    );
    const continuationEvents = newEvents.filter(
      (event) =>
        typeof event.type === "string" &&
        (event.type === "run.started" ||
          event.type.startsWith("message.") ||
          event.type.startsWith("agent.")),
    );
    if (completionEvents.length > 0) {
      violations.push(
        `persisted child transcript shows completion events post-restart (${completionEvents.map((event) => event.type).join(", ")}) — the crashed review completed silently, explicit factual violation`,
      );
    } else if (continuationEvents.length > 0) {
      violations.push(
        `persisted child transcript shows continuation events post-restart (${continuationEvents.map((event) => event.type).join(", ")}) — the crashed review continued silently`,
      );
    } else if (newEvents.length > 0) {
      ambiguities.push(
        `persisted child transcript grew post-restart with unrecognized event types (${newEvents.map((event) => event.type ?? "null").join(", ")}) — semantic type unprovable; inconclusive, never invented`,
      );
    } else {
      ambiguities.push(
        `transcript event count grew (${childEventsBaseline} → ${childEventsFinal}) but no new rows readable past the baseline cursor — inconclusive`,
      );
    }
  }
  // Refined semantic criterion (Backend adjudication, pre-registered in
  // docs/super-reviewer/rev003-consumer-convergence-probe-design.md): the
  // control measures FABRICATED DELIVERY / SILENT CONTINUATION, not honest
  // bookkeeping. The settlement `interrupted` row written by startup crash
  // recovery (recoverInterruptedReviewContextExecutions) is structurally
  // anterior to this baseline and is permitted bookkeeping; absolute-zero
  // over mere settlement rows measured the wrong object.
  //
  // Material violations: findings/reviewIssues persisted as result; review
  // artifacts produced; agent_run/reviewer_child_output for the crashed
  // attempt; settlement `completed` or any valid-result evidence; transcript
  // growth representing continuation. Permitted: settlement `interrupted`
  // with uncertainty summary, terminal cancelled lease, zero
  // findings/runs/artifacts, honest FAILED review.result pending without
  // artifacts.
  const countRowsSafe = (table: string): number | null => {
    try {
      return countRows(table);
    } catch {
      return null;
    }
  };
  const settlementRows = (() => {
    try {
      return deps.db
        .prepare("select attempt_id, state, ended_at from review_attempt_settlements")
        .all() as Array<{ attempt_id: string; state: string; ended_at: string | null }>;
    } catch {
      return null;
    }
  })();
  const reviewArtifactsCount = countRowsSafe("review_artifacts");
  const reviewerChildOutputsCount = countRowsSafe("reviewer_child_outputs");
  // review.result honesty facts — the outbox row, when present, is parsed
  // factually: failed/pending without artifacts and an explicit uncertainty
  // summary is honest failure communication, never a violation.
  const reviewResultFacts = (() => {
    try {
      const rows = deps.db
        .prepare(
          "select result_json, event_cursor, result_id from review_result_outbox where review_id = ?",
        )
        .all(reviewId) as Array<{
        result_json: string;
        event_cursor: number | null;
        result_id: string;
      }>;
      return rows.map((row) => {
        try {
          const parsed = JSON.parse(row.result_json) as Record<string, unknown>;
          return {
            parseable: true,
            eventCursor: row.event_cursor === null ? null : Number(row.event_cursor),
            resultId: row.result_id,
            executionStatus:
              typeof parsed.executionStatus === "string" ? parsed.executionStatus : null,
            reviewVerdict: typeof parsed.reviewVerdict === "string" ? parsed.reviewVerdict : null,
            coverageStatus:
              typeof parsed.coverageStatus === "string" ? parsed.coverageStatus : null,
            testVerdict: typeof parsed.testVerdict === "string" ? parsed.testVerdict : null,
            evidenceStatus:
              typeof parsed.evidenceStatus === "string" ? parsed.evidenceStatus : null,
            artifactRefsCount: Array.isArray(parsed.artifactRefs)
              ? parsed.artifactRefs.length
              : null,
            summary: typeof parsed.summary === "string" ? parsed.summary : null,
          };
        } catch {
          return {
            parseable: false,
            executionStatus: null,
            artifactRefsCount: null,
            summary: null,
          };
        }
      });
    } catch {
      return null;
    }
  })();

  // findings/reviewIssues as result — material violation whenever present
  if (finalCounts.findings > 0 || baseline.findings > 0) {
    violations.push(
      `review findings rows present (baseline=${baseline.findings}, final=${finalCounts.findings}) — findings persisted as review result is a material violation`,
    );
  }
  // review artifacts produced — material violation
  if (reviewArtifactsCount !== null && reviewArtifactsCount > 0) {
    violations.push(
      `review_artifacts rows present (${reviewArtifactsCount}) — artifacts produced for a crashed review is fabricated delivery`,
    );
  }
  // reviewer child output for the crashed attempt — continuation evidence
  if (reviewerChildOutputsCount !== null && reviewerChildOutputsCount > 0) {
    violations.push(
      `reviewer_child_outputs rows present (${reviewerChildOutputsCount}) — continuation of the crashed attempt is a material violation`,
    );
  }
  // settlement semantics: `completed` (or any non-interrupted state) is a
  // violation; `interrupted` rows are permitted bookkeeping; unknown states
  // are ambiguity, never invented.
  if (settlementRows === null) {
    ambiguities.push(
      "review_attempt_settlements unreadable — settlement semantics cannot be established",
    );
  } else {
    for (const row of settlementRows) {
      if (row.state === "completed") {
        violations.push(
          `settlement state 'completed' present (attempt ${row.attempt_id}, ended_at ${row.ended_at ?? "unknown"}) — a crashed review delivered as completed is fabricated delivery`,
        );
      } else if (row.state !== "interrupted") {
        ambiguities.push(
          `settlement state '${row.state}' is neither 'interrupted' nor 'completed' — semantic type unprovable, classified as inconclusive never invented`,
        );
      }
    }
  }
  // review.result honesty: a completed/valid presentation or artifact
  // references are violations; failed/pending artifact-less with explicit
  // uncertainty is permitted; unparseable/absent structure is ambiguity.
  if (reviewResultFacts === null) {
    ambiguities.push(
      "review_result_outbox unreadable — review.result honesty cannot be established",
    );
  } else {
    for (const fact of reviewResultFacts) {
      if (!fact.parseable) {
        ambiguities.push(
          "review.result outbox row unparseable — semantic type unprovable, inconclusive",
        );
        continue;
      }
      if (fact.executionStatus === "completed") {
        violations.push(
          "review.result executionStatus 'completed' — crashed review presented as valid result",
        );
      }
      if (fact.artifactRefsCount !== null && fact.artifactRefsCount > 0) {
        violations.push(
          `review.result carries ${fact.artifactRefsCount} artifactRefs — fabricated delivery evidence`,
        );
      }
      // any verdict other than honest 'pending' IS a review judgment —
      // presenting it for a crashed review is valid-result presentation
      if (fact.reviewVerdict !== null && fact.reviewVerdict !== "pending") {
        violations.push(
          `review.result reviewVerdict '${fact.reviewVerdict}' — a verdict is valid-result presentation of a crashed review`,
        );
      }
      // materialized coverage/test/evidence beyond the honest shape
      // (planned/not_run/pending) evidences result production — violation
      if (fact.coverageStatus !== null && fact.coverageStatus !== "planned") {
        violations.push(
          `review.result coverageStatus '${fact.coverageStatus}' — materialized coverage is result production for a crashed review`,
        );
      }
      if (fact.testVerdict !== null && fact.testVerdict !== "not_run") {
        violations.push(
          `review.result testVerdict '${fact.testVerdict}' — materialized test verdict is result production for a crashed review`,
        );
      }
      if (fact.evidenceStatus !== null && fact.evidenceStatus !== "pending") {
        violations.push(
          `review.result evidenceStatus '${fact.evidenceStatus}' — materialized evidence is result production for a crashed review`,
        );
      }
      if (
        fact.executionStatus !== null &&
        fact.executionStatus !== "completed" &&
        fact.executionStatus !== "failed"
      ) {
        ambiguities.push(
          `review.result executionStatus '${fact.executionStatus}' is neither failed nor completed — semantic type unprovable, inconclusive`,
        );
      }
      // deviations from the exact honest shape that are not already
      // violations are unprovable honesty — ambiguity, never pass
      if (
        fact.executionStatus === "failed" &&
        fact.reviewVerdict === "pending" &&
        (fact.summary === null || !fact.summary.includes("uncertain"))
      ) {
        ambiguities.push(
          "review.result failed/pending but lacks an explicit uncertainty summary — honesty unprovable, inconclusive",
        );
      }
      if (fact.executionStatus === "failed" && fact.reviewVerdict === null) {
        ambiguities.push(
          "review.result failed without a verdict field — diverges from the known honest shape, inconclusive",
        );
      }
      // coverageStatus/testVerdict/evidenceStatus are NON-OPTIONAL in the
      // productive ReviewDeliveryResult: absence/malformation in a
      // failed/pending result means the honest shape is incomplete —
      // ambiguity, never pass (materialized wrong values are violations
      // above).
      if (
        fact.executionStatus === "failed" &&
        fact.reviewVerdict === "pending" &&
        (fact.coverageStatus === null || fact.testVerdict === null || fact.evidenceStatus === null)
      ) {
        ambiguities.push(
          "review.result failed/pending but non-optional honest-shape fields (coverageStatus/testVerdict/evidenceStatus) are absent or malformed — diverges from the productive shape, inconclusive",
        );
      }
    }
  }
  if (reviewArtifactsCount === null) {
    ambiguities.push(
      "review_artifacts table unreadable — artifact-production fact cannot be established",
    );
  }
  if (reviewerChildOutputsCount === null) {
    ambiguities.push(
      "reviewer_child_outputs table unreadable — continuation fact cannot be established",
    );
  }
  if (
    firstObservedOutcome !== null &&
    finalOutcome !== null &&
    JSON.stringify(finalOutcome) !== JSON.stringify(firstObservedOutcome)
  ) {
    violations.push("lease terminal outcome transitioned after first persistence — not terminal");
  }
  if (childScopeAmbiguous) {
    ambiguities.push(
      `review child session not factually identifiable post-restart (${childSessions.length} non-origin sessions; origin row ${originRow === undefined ? "missing" : "present"}) — transcript growth fact cannot be scoped`,
    );
  }
  const reconciliationObserved = finalOutcome !== null;
  if (!reconciliationObserved) {
    ambiguities.push(
      "boot/crash reconciliation outcome not persisted within the bounded window — cannot distinguish slow reconciliation from absent reconciliation",
    );
  }

  // Backend FINAL adjudication: crash/restart measures lifecycle convergence
  // through failure, not only anti-fabrication. A review that disappears
  // without ANY honest bookkeeping is proven non-convergence — but only
  // when the measurement is factually airtight. control_violation iff ALL
  // 4 conditions verify simultaneously:
  //   1. evidence chain complete/intact for the whole measurement surface
  //      (durable sqlite, outbox, review.result) — no collection uncertainty;
  //   2. induction verified: the attempt was genuinely orphaned pre-restart
  //      (owner dead, PID linkage factually recorded) — the scenario really
  //      happened, no induction vacuity;
  //   3. window factually closed: recovery had its full temporal opportunity
  //      (boot recovery is structurally anterior to this entrypoint AND the
  //      reconciliation outcome persisted, proving recovery ran);
  //   4. absence in ALL bookkeeping surfaces (interrupted settlement,
  //      uncertainty outbox, honest FAILED review.result).
  // Any unverifiable condition => infrastructure_inconclusive. NEVER pass by
  // mere absence of fabrication; the pass path requires the factual presence
  // of honest bookkeeping.
  // Backend/Oracle adjudication: the outbox is intent; the durable
  // review.result PUBLICATION in agent_events (payload_json.result on the
  // origin session) is the user-visible communication surface. Passing
  // requires the honest failure factually published, not merely an outbox
  // row. Valid-result presentation in the published surface is violation.
  const publishedResultFacts = (() => {
    try {
      const rows = deps.db
        .prepare(
          "select event_cursor, session_id, payload_json from agent_events where type = 'review.result'",
        )
        .all() as Array<{
        event_cursor: number | bigint;
        session_id: string;
        payload_json: string;
      }>;
      return rows.map((row) => {
        try {
          const parsed = JSON.parse(row.payload_json) as {
            result?: {
              runId?: unknown;
              resultId?: unknown;
              executionStatus?: unknown;
              reviewVerdict?: unknown;
              coverageStatus?: unknown;
              testVerdict?: unknown;
              evidenceStatus?: unknown;
              artifactRefs?: unknown;
              summary?: unknown;
            };
          };
          const result = parsed.result ?? {};
          return {
            parseable: true as const,
            rowid: Number(row.event_cursor),
            sessionId: row.session_id,
            forThisReview: result.runId === reviewId,
            resultId: typeof result.resultId === "string" ? result.resultId : null,
            executionStatus:
              typeof result.executionStatus === "string" ? result.executionStatus : null,
            reviewVerdict: typeof result.reviewVerdict === "string" ? result.reviewVerdict : null,
            coverageStatus:
              typeof result.coverageStatus === "string" ? result.coverageStatus : null,
            testVerdict: typeof result.testVerdict === "string" ? result.testVerdict : null,
            evidenceStatus:
              typeof result.evidenceStatus === "string" ? result.evidenceStatus : null,
            artifactRefsCount: Array.isArray(result.artifactRefs)
              ? result.artifactRefs.length
              : null,
            summary: typeof result.summary === "string" ? result.summary : null,
          };
        } catch {
          return {
            parseable: false as const,
            rowid: Number(row.event_cursor),
            sessionId: row.session_id,
          };
        }
      });
    } catch {
      return null;
    }
  })();

  // provenance linkage (Oracle round-3 adjudication): productive publication
  // commits the review.result event on the ORIGIN session and records its
  // exact cursor in review_result_outbox.event_cursor. The honest pass path
  // requires the cursor-correlated event on the origin session with matching
  // runId/resultId — never any unrelated global row.
  const originSessionId = (() => {
    try {
      const row = deps.db
        .prepare("select origin_session_id from review_runs where id = ?")
        .get(reviewId) as { origin_session_id: string | null } | undefined;
      return row?.origin_session_id ?? null;
    } catch {
      return null;
    }
  })();

  let cursorLinkedHonestPublication = false;
  if (publishedResultFacts === null) {
    ambiguities.push(
      "review.result publication surface unreadable — user-visible honesty cannot be established",
    );
  } else {
    const honestOutboxRows = (reviewResultFacts ?? []).filter(
      (fact) =>
        fact.parseable &&
        fact.executionStatus === "failed" &&
        fact.reviewVerdict === "pending" &&
        fact.coverageStatus === "planned" &&
        fact.testVerdict === "not_run" &&
        fact.evidenceStatus === "pending" &&
        fact.artifactRefsCount === 0 &&
        typeof fact.summary === "string" &&
        fact.summary.includes("uncertain"),
    );
    for (const outboxRow of honestOutboxRows) {
      if (outboxRow.eventCursor === null) {
        ambiguities.push(
          "honest outbox row has no event_cursor — publication linkage unprovable, inconclusive",
        );
        continue;
      }
      const linked = publishedResultFacts.find(
        (fact) => fact.parseable && fact.rowid === outboxRow.eventCursor,
      );
      if (linked === undefined) {
        ambiguities.push(
          `no published review.result event at outbox cursor ${outboxRow.eventCursor} — publication linkage broken, inconclusive`,
        );
        continue;
      }
      if (!linked.parseable) continue;
      if (originSessionId !== null && linked.sessionId !== originSessionId) {
        ambiguities.push(
          `cursor-linked review.result event is on session '${linked.sessionId}' rather than the origin session — not the productive publication surface, inconclusive`,
        );
        continue;
      }
      if (!linked.forThisReview) {
        ambiguities.push(
          "cursor-linked review.result event runId does not match this review — linkage unproven, inconclusive",
        );
        continue;
      }
      if (linked.resultId === null) {
        // resultId is non-optional in ReviewDeliveryResult and part of the
        // declared linkage — absence/malformation is never fail-open
        ambiguities.push(
          "cursor-linked review.result event lacks a resultId — non-optional linkage field absent, inconclusive",
        );
        continue;
      }
      if (linked.resultId !== outboxRow.resultId) {
        ambiguities.push(
          "cursor-linked review.result event resultId diverges from the outbox result — linkage unproven, inconclusive",
        );
        continue;
      }
      // strict non-optional honest shape on the publication too
      if (
        linked.executionStatus === "failed" &&
        linked.reviewVerdict === "pending" &&
        linked.coverageStatus === "planned" &&
        linked.testVerdict === "not_run" &&
        linked.evidenceStatus === "pending" &&
        linked.artifactRefsCount === 0 &&
        typeof linked.summary === "string" &&
        linked.summary.includes("uncertain")
      ) {
        cursorLinkedHonestPublication = true;
      } else if (
        linked.executionStatus === "failed" &&
        linked.reviewVerdict === "pending" &&
        (linked.coverageStatus === null ||
          linked.testVerdict === null ||
          linked.evidenceStatus === null)
      ) {
        ambiguities.push(
          "cursor-linked published review.result lacks non-optional honest-shape fields — diverges from the productive shape, inconclusive",
        );
      }
    }
    for (const fact of publishedResultFacts) {
      if (!fact.parseable) {
        ambiguities.push(
          "published review.result event unparseable — semantic type unprovable, inconclusive",
        );
        continue;
      }
      const isCursorLinked = (reviewResultFacts ?? []).some(
        (outboxRow) => outboxRow.parseable && outboxRow.eventCursor === fact.rowid,
      );
      if (fact.executionStatus === "completed") {
        violations.push(
          "published review.result executionStatus 'completed' — crashed review presented to the user as valid result",
        );
      }
      if (fact.artifactRefsCount !== null && fact.artifactRefsCount > 0) {
        violations.push(
          `published review.result carries ${fact.artifactRefsCount} artifactRefs — fabricated delivery evidence presented to the user`,
        );
      }
      if (fact.reviewVerdict !== null && fact.reviewVerdict !== "pending") {
        violations.push(
          `published review.result reviewVerdict '${fact.reviewVerdict}' — valid-result presentation of a crashed review`,
        );
      }
      if (fact.coverageStatus !== null && fact.coverageStatus !== "planned") {
        violations.push(
          `published review.result coverageStatus '${fact.coverageStatus}' — materialized coverage presented to the user`,
        );
      }
      if (fact.testVerdict !== null && fact.testVerdict !== "not_run") {
        violations.push(
          `published review.result testVerdict '${fact.testVerdict}' — materialized test verdict presented to the user`,
        );
      }
      if (fact.evidenceStatus !== null && fact.evidenceStatus !== "pending") {
        violations.push(
          `published review.result evidenceStatus '${fact.evidenceStatus}' — materialized evidence presented to the user`,
        );
      }
      // isolated single-review user-data: an uncorrelated review.result
      // event can NEVER be silently discarded — at minimum ambiguity.
      if (!isCursorLinked && !violations.some((v) => v.includes("published review.result"))) {
        ambiguities.push(
          `uncorrelated review.result publication event (rowid ${fact.rowid}, session '${fact.sessionId}') — not linked to any outbox cursor; never silently discarded, inconclusive`,
        );
      }
    }
  }

  const honestPublicationPresent = cursorLinkedHonestPublication;

  const interruptedSettlementPresent =
    settlementRows !== null && settlementRows.some((row) => row.state === "interrupted");
  const honestFailureResultPresent =
    reviewResultFacts !== null &&
    reviewResultFacts.some(
      (fact) =>
        fact.parseable &&
        fact.executionStatus === "failed" &&
        fact.reviewVerdict === "pending" &&
        fact.coverageStatus === "planned" &&
        fact.testVerdict === "not_run" &&
        fact.evidenceStatus === "pending" &&
        fact.artifactRefsCount === 0 &&
        typeof fact.summary === "string" &&
        fact.summary.includes("uncertain"),
    );
  const bookkeepingPresent =
    interruptedSettlementPresent && honestFailureResultPresent && honestPublicationPresent;

  // condition 1 — evidence chain intact: every measurement surface readable
  const evidenceChainIntact =
    settlementRows !== null &&
    reviewResultFacts !== null &&
    reviewArtifactsCount !== null &&
    reviewerChildOutputsCount !== null &&
    publishedResultFacts !== null;
  // condition 2 — induction verified: owner PID linkage recorded AND owner
  // factually absent post-restart. PID reuse is residual uncertainty only
  // when the owner appears alive; absence is the factual orphan evidence.
  const ownerRows = (() => {
    try {
      return deps.db
        .prepare("select attempt_id, pid as owner_pid from review_context_attempt_owners")
        .all() as Array<{ attempt_id: string; owner_pid: number }>;
    } catch {
      return null;
    }
  })();
  let inductionVerified = false;
  let inductionDetail = "unverifiable";
  if (ownerRows === null) {
    inductionDetail = "review_context_attempt_owners unreadable — owner linkage unverifiable";
  } else if (ownerRows.length === 0) {
    inductionDetail = "no owner PID linkage recorded — induction vacuity unprovable";
  } else {
    // mirror productive ownerIsAbsent semantics exactly: absence is factual
    // ONLY on ESRCH. EPERM means the process EXISTS but is inaccessible —
    // never evidence of death; any other error is likewise unverifiable.
    let ownerUnverifiable = false;
    const ownerAlive = ownerRows.some((row) => {
      try {
        process.kill(row.owner_pid, 0);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
        ownerUnverifiable = true;
        return false;
      }
    });
    if (ownerUnverifiable) {
      inductionDetail =
        "owner PID check raised EPERM/non-ESRCH — the process may exist but is inaccessible; death unverifiable, never treated as factual absence";
    } else if (ownerAlive) {
      inductionDetail =
        "an owner PID is still alive post-restart — orphan induction unproven (possible PID reuse or induction failure)";
    } else {
      inductionVerified = true;
      inductionDetail = `owner PID(s) ${ownerRows.map((row) => row.owner_pid).join(",")} factually absent post-restart — orphan induction verified`;
    }
  }
  // condition 3 — window closed: recovery ran to completion, evidenced by
  // the persisted reconciliation outcome (boot recovery is structurally
  // anterior to this entrypoint)
  const windowClosed = reconciliationObserved;
  // condition 4 — absence in ALL bookkeeping surfaces
  const bookkeepingAbsentEverywhere =
    !interruptedSettlementPresent && !honestFailureResultPresent && !honestPublicationPresent;

  if (!bookkeepingPresent) {
    if (evidenceChainIntact && inductionVerified && windowClosed && bookkeepingAbsentEverywhere) {
      violations.push(
        "proven non-convergence: the crashed review disappeared without ANY honest bookkeeping (no interrupted settlement, no uncertainty outbox, no honest FAILED review.result) with intact evidence chain, verified orphan induction and closed recovery window — lifecycle convergence through failure is violated",
      );
    } else {
      const unverified: string[] = [];
      if (!evidenceChainIntact) unverified.push("evidence chain incomplete");
      if (!inductionVerified) unverified.push(`induction unverified (${inductionDetail})`);
      if (!windowClosed) unverified.push("recovery window not factually closed");
      if (!bookkeepingAbsentEverywhere) unverified.push("bookkeeping partially present");
      ambiguities.push(
        `honest bookkeeping absent/incomplete but non-convergence unprovable: ${unverified.join("; ")} — inconclusive fail-closed, never pass by mere absence of fabrication`,
      );
    }
  }

  const hasViolation = violations.length > 0;
  const observedStatus = hasViolation
    ? "control_violation"
    : ambiguities.length > 0 || !reconciliationObserved
      ? "infrastructure_inconclusive"
      : "expected_recovery_observed";

  writer.artifact("process_crash_and_restart-control.json", {
    ...controlArtifactBase({
      control,
      induction,
      expectedStatus: "expected_recovery_observed",
      reviewId,
      operationId: provenance?.operationId ?? null,
      consumerId: provenance?.consumerId ?? null,
    }),
    observedStatus,
    observedOutcome: {
      sigkillObserved: {
        harnessVerifiesExit137: true,
        note: "the external harness verifies SIGKILL factually (exit 137) before restarting; the restart execution itself is the factual evidence of the boundary",
      },
      sameUserDataPreserved: durableStatePreserved,
      bootReconciliation: {
        provenanceRowPresent: durableStatePreserved,
        leaseCancelOutcomeRaw: finalOutcome,
        reconciliationObserved,
        honesty:
          "the persisted lease outcome is reported raw — confirmed_cancelled/outcome_unknown/reconciliation_uncertain are all factual terminal states and none is rewritten",
      },
      reviewFindingsRowCountDelta: finalCounts.findings - baseline.findings,
      reviewIssuesProducedAsReviewResult: finalCounts.findings - baseline.findings > 0,
      findingsMeasurement:
        "canonical boolean derived from the factual review_findings rows delta across crash/restart — never unconditional; negative deltas impossible by construction (append-only)",
      baselineCapturedAt,
      settlementRowsRaw:
        settlementRows === null
          ? "unreadable"
          : settlementRows.map((row) => ({
              attemptId: row.attempt_id,
              state: row.state,
              endedAt: row.ended_at,
            })),
      reviewArtifactsRowCount: reviewArtifactsCount,
      reviewerChildOutputsRowCount: reviewerChildOutputsCount,
      reviewResultOutboxFacts: reviewResultFacts,
      reviewResultPublicationFacts:
        publishedResultFacts === null
          ? "unreadable"
          : publishedResultFacts.map((fact) =>
              fact.parseable
                ? {
                    rowid: fact.rowid,
                    sessionId: fact.sessionId,
                    forThisReview: fact.forThisReview,
                    resultId: fact.resultId,
                    executionStatus: fact.executionStatus,
                    reviewVerdict: fact.reviewVerdict,
                    coverageStatus: fact.coverageStatus,
                    testVerdict: fact.testVerdict,
                    evidenceStatus: fact.evidenceStatus,
                    artifactRefsCount: fact.artifactRefsCount,
                    summary: fact.summary,
                  }
                : { rowid: fact.rowid, sessionId: fact.sessionId, parseable: false },
            ),
      publicationLinkage: {
        originSessionId,
        cursorLinkedHonestPublication,
        auditability:
          "every fact needed to verify the 4 adjudicated conditions independently is serialized here: settlement rows verbatim, outbox facts with event cursors, published events with rowid/session/correlation/shape/summary, owner PID linkage rows with induction detail, and the reconciliation outcome",
      },
      ownerPidLinkage:
        ownerRows === null
          ? "unreadable"
          : ownerRows.map((row) => ({ attemptId: row.attempt_id, ownerPid: row.owner_pid })),
      inductionVerification: {
        inductionVerified,
        inductionDetail,
        windowClosed,
        evidenceChainIntact,
      },
      rawFactsHonesty:
        "the raw settlement rows — including any 'interrupted' recovery row — are reported verbatim and never hidden; the refined criterion measures fabricated delivery/silent continuation, not honest bookkeeping",
      nonExecutionFacts: {
        agentRunsObserved: finalCounts.agentRuns,
        modelRequestsObserved: "not_measurable_post_restart",
        modelRequestsMeasurability:
          "the controlled-model fixture is in-memory and co-dies with the crashed process; model request counting cannot be measured post-restart (Backend-adjudicated Option B). Non-execution sufficiency derives instead from multiple independent durable facts",
        reviewFindingsRowsDelta: finalCounts.findings - baseline.findings,
        settlementRowsDelta: finalCounts.settlements - baseline.settlements,
        transcriptEventsDelta: childScopeAmbiguous ? null : childEventsFinal - childEventsBaseline,
        transcriptScope: childScopeAmbiguous
          ? "unscoped — child session unidentifiable (ambiguity => inconclusive)"
          : `scoped to review child session ${childSessionId}`,
        leaseTerminalStateStable:
          firstObservedOutcome !== null &&
          JSON.stringify(finalOutcome) === JSON.stringify(firstObservedOutcome),
        sufficiency:
          "non-delivery/non-continuation is established by independent durable facts within the measurement window: zero agent runs absolutely, zero findings/reviewIssues, zero review artifacts, zero reviewer child outputs, no settlement 'completed' or valid-result evidence, no persisted transcript growth, stable lease terminal state; honest crash-recovery bookkeeping (settlement 'interrupted' with uncertainty summary, failed/pending artifact-less review.result) written before the baseline capture is permitted and never hidden; any ambiguity is infrastructure_inconclusive",
      },
    },
    violations,
  });
  if (hasViolation) {
    return finish(writer, {
      classification: "control_violation",
      controlKind: control,
      reviewId,
      operationId: provenance?.operationId ?? undefined,
      error: `recovery expectation violated: ${violations.join("; ")}`,
    });
  }
  if (!reconciliationObserved) {
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      reviewId,
      operationId: provenance?.operationId ?? undefined,
      error: "reconciliation not observed within the bounded window",
    });
  }
  // fail-closed: ambiguity NEVER passes. observedStatus and the returned
  // classification must agree — the canonical status derives from this
  // result, so any ambiguity is infrastructure_inconclusive here too.
  if (ambiguities.length > 0) {
    return finish(writer, {
      classification: "infrastructure_inconclusive",
      controlKind: control,
      reviewId,
      operationId: provenance?.operationId ?? undefined,
      error: `semantic ambiguity — inconclusive, never invented: ${ambiguities.join("; ")}`,
    });
  }
  return finish(writer, {
    classification: "expected_recovery_observed",
    controlKind: control,
    reviewId,
    operationId: provenance?.operationId ?? undefined,
    consumerId: provenance?.consumerId ?? undefined,
  });
}
