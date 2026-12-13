import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  type ConsumerNegativeControlResult,
  parseConsumerProbeControlSelection,
  runConsumerNegativeControlComposition,
} from "./rev003-consumer-negative-matrix";
import {
  type ConsumerProbeCompositionResult,
  runConsumerPositiveComposition,
} from "./rev003-consumer-probe-composition";

const activationEnv = "MODUS_REV003_CONSUMER_PROBE";
const resultPathEnv = "MODUS_REV003_CONSUMER_PROBE_RESULT";
const artifactRootEnv = "MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT";
const controlEnv = "MODUS_REV003_CONSUMER_PROBE_CONTROL";

type ProbeEnv = Record<string, string | undefined>;

function nonEmpty(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function writeAtomicJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.consumer-${process.pid}-${Date.now()}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

export function rev003ConsumerProbeActivated(env: ProbeEnv = process.env): boolean {
  return env[activationEnv] === "1";
}

/** Probe-only consumer-convergence boundary. Activated inside the packaged
 * sidecar, it runs the positive composition or one negative control over the
 * real transport and exports factual artifacts. Each individual result
 * remains non-probatory BY DESIGN: the tripartite proof classification is
 * assembled exclusively by the workflow orchestrator over all 8 executions —
 * never by a single execution. */
export async function runRev003ConsumerProbeEntrypoint(
  env: ProbeEnv = process.env,
  transport?: { rpcPort: number; rpcToken: string },
): Promise<void> {
  if (!rev003ConsumerProbeActivated(env)) return;
  const resultPath = env[resultPathEnv];
  if (!nonEmpty(resultPath)) {
    console.error("[rev003-consumer-probe] result path is required");
    return;
  }
  const artifactRoot = nonEmpty(env[artifactRootEnv]) ? resolve(env[artifactRootEnv]) : undefined;

  const base = {
    schemaVersion: 1,
    kind: "rev003-consumer-convergence-probe-result",
    externalCorrelation: {
      observationRunId: env.GITHUB_RUN_ID ? `ci-${env.GITHUB_RUN_ID}` : "ci-local",
      observationAttemptId: env.GITHUB_RUN_ATTEMPT ? `ci-${env.GITHUB_RUN_ATTEMPT}` : "ci-local",
      nonProductiveCorrelationOnly: true,
      provenanceSourceOfTruth: "consumer_convergence_productive_execution_facts",
    },
    rawArtifactRoot: artifactRoot,
    platform: { os: process.platform, arch: process.arch },
    productiveProbeEntrypointBoundary: true,
    negativeMatrixImplemented: true,
    workflowImplemented: true,
    nonProbatory:
      "an individual execution is mechanism, not proof: the tripartite classification is assembled only by the workflow orchestrator over all 8 sequential isolated executions; this result alone never constitutes proof_pass or canonical evidence",
    infrastructureInconclusiveNeverCountsAsProof: true,
    infrastructureInconclusiveBreaksConsecutivePassCounting: true,
    claims: {
      productWideReady: false,
      multiplatformSupport: false,
      rev003Homologated: false,
      consumerConvergenceHomologated: false,
      agentWorkloadSandboxedInRuntime: false,
      temporalStability: false,
    },
  };

  const missing: string[] = [];
  if (!artifactRoot) missing.push(artifactRootEnv);
  if (!transport) missing.push("sidecar rpc transport wiring");
  if (missing.length > 0) {
    writeAtomicJson(resolve(resultPath), {
      ...base,
      proofOutcome: "infrastructure_inconclusive",
      artifactsMeasuredAtExecution: false,
      consumerProbeExecutionImplemented: true,
      inconclusiveOrFailureReason: `consumer probe cannot establish required inputs; missing ${missing.join(", ")}`,
      claims: { ...base.claims, consumerProbeExecuted: false },
    });
    return;
  }
  const endpoint = transport as { rpcPort: number; rpcToken: string };
  const root = artifactRoot as string;

  // Negative control selection is fail-closed: unknown values write an
  // honest error result instead of silently running the positive path.
  const selection = parseConsumerProbeControlSelection(env[controlEnv]);
  if (selection.error !== undefined) {
    writeAtomicJson(resolve(resultPath), {
      ...base,
      proofOutcome: "composition_error",
      artifactsMeasuredAtExecution: false,
      consumerProbeExecutionImplemented: true,
      inconclusiveOrFailureReason: selection.error,
      claims: { ...base.claims, consumerProbeExecuted: false },
    });
    return;
  }

  let composition: ConsumerProbeCompositionResult | ConsumerNegativeControlResult;
  try {
    if (selection.control) {
      composition = await runConsumerNegativeControlComposition({
        control: selection.control,
        rpcPort: endpoint.rpcPort,
        rpcToken: endpoint.rpcToken,
        artifactRoot: root,
      });
    } else {
      composition = await runConsumerPositiveComposition({
        rpcPort: endpoint.rpcPort,
        rpcToken: endpoint.rpcToken,
        artifactRoot: root,
      });
    }
  } catch (error) {
    writeAtomicJson(resolve(resultPath), {
      ...base,
      proofOutcome: "infrastructure_inconclusive",
      artifactsMeasuredAtExecution: false,
      consumerProbeExecutionImplemented: true,
      inconclusiveOrFailureReason: `composition threw unexpectedly: ${error instanceof Error ? error.message : String(error)}`,
      claims: { ...base.claims, consumerProbeExecuted: false },
    });
    return;
  }

  const completed = composition.classification === "positive_composition_completed";
  const negativeObserved = composition.classification.startsWith("expected_");
  // Honest measurement: true only when EVERY exported artifact was factually
  // measured (sha256/sizeBytes at execution); partial coverage stays false.
  const measured = composition.measurementCoverageComplete === true;
  writeAtomicJson(resolve(resultPath), {
    ...base,
    controlKind: selection.control ?? null,
    // NEVER proof_pass in an individual execution: composition execution is
    // mechanism, not proof. Even fully observed controls are explicitly
    // non-probatory — the workflow orchestrator owns the classification.
    proofOutcome: completed
      ? "positive_composition_completed_non_probatory"
      : negativeObserved
        ? `${composition.classification}_non_probatory`
        : composition.classification,
    // Honest measurement: true only when sha256/sizeBytes were factually
    // measured at execution; never asserted without measuring.
    artifactsMeasuredAtExecution: measured,
    artifactMeasurements: composition.artifactMeasurements ?? {},
    consumerProbeExecutionImplemented: true,
    reviewId: composition.reviewId ?? null,
    operationId: composition.operationId ?? null,
    consumerId: composition.consumerId ?? null,
    artifactPaths: composition.artifactPaths,
    ...(composition.error !== undefined ? { inconclusiveOrFailureReason: composition.error } : {}),
    claims: { ...base.claims, consumerProbeExecuted: completed || negativeObserved },
  });
}
