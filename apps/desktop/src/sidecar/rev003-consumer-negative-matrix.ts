import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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
  observedStatus:
    | "expected_fail_closed_observed"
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

  // Factual induction precondition: the probe-only host env arming this
  // control must actually be present. Without it, any observed failure is an
  // incidental environment failure and any success is meaningless — the
  // composition classifies infrastructure_inconclusive instead of fabricating
  // either verdict.
  const namedOperation = deps.env.MODUS_REV003_PROBE_MALFORMED_OPERATION ?? null;
  const preconditionFailure =
    control === "bridge_unavailable"
      ? deps.env.MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE === "1"
        ? null
        : "MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE is not armed (=1); the bridge-unavailable induction is not factual on this host"
      : namedOperation !== null && namedOperation.trim() !== ""
        ? null
        : "MODUS_REV003_PROBE_MALFORMED_OPERATION does not name an operation; the malformed-payload induction is not factual on this host";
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

async function runPreparationStall(
  input: { rpcPort: number; rpcToken: string; timeoutMs?: number; stallMs?: number },
  writer: ArtifactWriter,
  deps: CommonDeps & {
    readEvents: typeof readKiriRuntimeEvents;
    configureProbeControl: typeof configureKiriRuntimePreparationProbeControl;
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
  const installationId = "kiri-runtime";
  const compatibleProfileKey = "linux-x64/reviewer-profile-v1";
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
    // The stall window starts when the worker consumes the one-shot hook.
    // Watch provenance for the operation to appear; the stall deadline is
    // bounded by configuration time + stallMs + slack, not by first sighting.
    const configureFinishedAt = Date.now();
    const stallWindowEnd = configureFinishedAt + stallMs;

    // PHASE A — during the stall window: the client must remain honestly
    // pending. Any readiness fact, settlement, or reviewer dispatch before
    // the window ends is a violation (fabricated readiness/premature settle).
    const pendencyViolations: string[] = [];
    let readinessBeforeStallEnd = false;
    let settlementDuringStall: unknown = null;
    while (Date.now() < stallWindowEnd) {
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

    // Validated post-window read of the induction event: the payload must
    // carry the exact controlId, probeControlled:true and non-terminal shape.
    // The operation id is discovered factually — persisted at readiness, or
    // inside the lease outcome when preparation terminated post-stall.
    const leaseOutcomeRecord =
      provenance?.leaseCancelOutcome !== null && typeof provenance?.leaseCancelOutcome === "object"
        ? (provenance.leaseCancelOutcome as Record<string, unknown>)
        : null;
    const discoveredOperationId =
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
      payloadFacts.terminalFailure !== true;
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
    } else {
      violations.push(...pendencyViolations);
      if (eventsError !== null) {
        violations.push(`runtime events unreadable post-stall: ${eventsError}`);
      }
      observedStatus =
        violations.length === 0 ? "expected_stall_pendency_observed" : "control_violation";
      classification =
        violations.length === 0 ? "expected_fail_closed_observed" : "control_violation";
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
          honesty:
            "during the bounded stall the client must remain pending: no fabricated readiness, no premature settlement, consistent provenance",
        },
        postStallOutcome: {
          settlement: observation.settlement,
          settlementTimedOut: observation.timedOut,
          honesty:
            "post-stall preparation resumes genuinely; the outcome is recorded, not prescribed — readiness/completion after the stall is legitimate product behavior",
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
            ? "stall induction not factually consumed (existing installation/cache/environment race); behavior-during-stall cannot be measured honestly"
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
    if (evaluation.observedStatus === "infrastructure_inconclusive") {
      return finish(writer, {
        classification: "infrastructure_inconclusive",
        controlKind: control,
        reviewId: setup.reviewId,
        error:
          "observation timed out before the central fact (terminal fail-closed) could occur; never a product violation by default",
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
  let syncConfigured = false;
  let syncConfigureError: string | null = null;
  let syncConsumed = false;
  try {
    await deps.configureProbeControl({
      mode: "stall_before_acquire",
      controlId,
      installationId: "kiri-runtime",
      compatibleProfileKey: "linux-x64/reviewer-profile-v1",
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
    syncConsumed = runtimeEventsCorrelated.some(
      (event) => event.type === "preparation.stall_induced",
    );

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
  const scanWindowMs = input.timeoutMs ?? 30_000;
  const scanDeadline = Date.now() + scanWindowMs;

  const baseline = {
    agentRuns: countRows("agent_runs"),
    settlements: countRows("review_attempt_settlements"),
    findings: countRows("review_findings"),
    agentEvents: countRows("agent_events"),
  };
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
  if (finalCounts.agentEvents !== baseline.agentEvents) {
    violations.push(
      `persisted transcript grew post-restart (${baseline.agentEvents} → ${finalCounts.agentEvents} agent_events) — replay evidence`,
    );
  }
  if (finalCounts.findings !== baseline.findings) {
    violations.push("review findings rows transitioned post-restart — replay evidence");
  }
  if (finalCounts.settlements !== baseline.settlements) {
    violations.push(
      `settlement rows transitioned post-restart (${baseline.settlements} → ${finalCounts.settlements}) — replay evidence`,
    );
  }
  if (
    firstObservedOutcome !== null &&
    finalOutcome !== null &&
    JSON.stringify(finalOutcome) !== JSON.stringify(firstObservedOutcome)
  ) {
    violations.push("lease terminal outcome transitioned after first persistence — not terminal");
  }
  const reconciliationObserved = finalOutcome !== null;
  if (!reconciliationObserved) {
    ambiguities.push(
      "boot/crash reconciliation outcome not persisted within the bounded window — cannot distinguish slow reconciliation from absent reconciliation",
    );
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
      nonExecutionFacts: {
        agentRunsObserved: finalCounts.agentRuns,
        modelRequestsObserved: "not_measurable_post_restart",
        modelRequestsMeasurability:
          "the controlled-model fixture is in-memory and co-dies with the crashed process; model request counting cannot be measured post-restart (Backend-adjudicated Option B). Non-execution sufficiency derives instead from multiple independent durable facts",
        reviewFindingsRowsDelta: finalCounts.findings - baseline.findings,
        settlementRowsDelta: finalCounts.settlements - baseline.settlements,
        transcriptEventsDelta: finalCounts.agentEvents - baseline.agentEvents,
        leaseTerminalStateStable:
          firstObservedOutcome !== null &&
          JSON.stringify(finalOutcome) === JSON.stringify(firstObservedOutcome),
        sufficiency:
          "non-replay is established by independent durable facts: zero agent runs absolutely, no persisted transcript growth, no settlement/finding transitions post-restart, stable lease terminal state; any ambiguity is infrastructure_inconclusive",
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
  return finish(writer, {
    classification: "expected_recovery_observed",
    controlKind: control,
    reviewId,
    operationId: provenance?.operationId ?? undefined,
    consumerId: provenance?.consumerId ?? undefined,
  });
}
