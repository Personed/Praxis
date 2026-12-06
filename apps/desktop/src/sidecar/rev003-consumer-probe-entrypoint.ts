import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const activationEnv = "MODUS_REV003_CONSUMER_PROBE";
const resultPathEnv = "MODUS_REV003_CONSUMER_PROBE_RESULT";
const artifactRootEnv = "MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT";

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

/** Probe-only consumer-convergence boundary. This slice intentionally does not
 * execute the positive path or workflow; activation without a complete future
 * execution composition is fail-closed infrastructure_inconclusive. */
export async function runRev003ConsumerProbeEntrypoint(env: ProbeEnv = process.env): Promise<void> {
  if (!rev003ConsumerProbeActivated(env)) return;
  const resultPath = env[resultPathEnv];
  if (!nonEmpty(resultPath)) {
    console.error("[rev003-consumer-probe] result path is required");
    return;
  }
  const artifactRoot = nonEmpty(env[artifactRootEnv]) ? resolve(env[artifactRootEnv]) : undefined;
  const missing: string[] = [];
  if (!artifactRoot) missing.push(artifactRootEnv);
  writeAtomicJson(resolve(resultPath), {
    schemaVersion: 1,
    kind: "rev003-consumer-convergence-probe-result",
    proofOutcome: "infrastructure_inconclusive",
    externalCorrelation: {
      observationRunId: env.GITHUB_RUN_ID ? `ci-${env.GITHUB_RUN_ID}` : "ci-local",
      observationAttemptId: env.GITHUB_RUN_ATTEMPT ? `ci-${env.GITHUB_RUN_ATTEMPT}` : "ci-local",
      nonProductiveCorrelationOnly: true,
      provenanceSourceOfTruth: "consumer_convergence_productive_execution_facts",
    },
    rawArtifactRoot: artifactRoot,
    artifactsMeasuredAtExecution: false,
    platform: { os: process.platform, arch: process.arch },
    productiveProbeEntrypointBoundary: true,
    consumerProbeExecutionImplemented: false,
    inconclusiveOrFailureReason:
      missing.length > 0
        ? `consumer probe boundary cannot establish required inputs; missing ${missing.join(", ")}`
        : "consumer probe execution composition is not implemented in this infrastructure slice",
    infrastructureInconclusiveNeverCountsAsProof: true,
    infrastructureInconclusiveBreaksConsecutivePassCounting: true,
    claims: {
      productWideReady: false,
      multiplatformSupport: false,
      rev003Homologated: false,
      consumerConvergenceHomologated: false,
      agentWorkloadSandboxedInRuntime: false,
      consumerProbeExecuted: false,
      temporalStability: false,
    },
  });
}
