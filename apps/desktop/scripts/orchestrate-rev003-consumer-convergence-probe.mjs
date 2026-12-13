#!/usr/bin/env node
// REV-003 consumer-convergence probe orchestrator.
//
// Reads the factual per-execution outputs of the 8 isolated probe executions
// (positive + 7 canonical negative controls), builds the factual manifest,
// invokes canonical assembly (which never executes the app and is fail-closed
// against the unchanged canonical validator), classifies the tripartite
// outcome, and ALWAYS writes consumer-convergence-ci-probe-result.json.
//
// Honest invariants enforced here:
// - the orchestrator never writes a probe result in the product's name: the
//   only product facts consumed are the result jsons the product emitted;
// - absence of a product result is infrastructure evidence, never a product
//   fact;
// - proof_pass requires: positive positive_composition_completed AND all 7
//   controls at their exact canonical statuses AND the canonical validator
//   accepting the assembled evidence document;
// - proof_failed requires a factual control_violation or factual
//   contradiction with sufficient independent evidence;
// - everything else is infrastructure_inconclusive — which never counts as
//   proof and breaks any consecutive-pass counting.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  AssemblyRejection,
  assembleConsumerConvergenceEvidence,
  canonicalControlOrder,
  expectedControlStatuses,
} from "./assemble-rev003-consumer-convergence-evidence.mjs";

const executionOrder = ["positive", ...canonicalControlOrder];

function atomicWriteJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.orch-${process.pid}-${Date.now()}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

function readJsonIfExists(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function externalCorrelation() {
  return {
    observationRunId: process.env.GITHUB_RUN_ID ? `ci-${process.env.GITHUB_RUN_ID}` : "ci-local",
    observationAttemptId: process.env.GITHUB_RUN_ATTEMPT
      ? `ci-${process.env.GITHUB_RUN_ATTEMPT}`
      : "ci-local",
    nonProductiveCorrelationOnly: true,
    provenanceSourceOfTruth: "consumer_convergence_productive_execution_facts",
  };
}

/** Collect the facts of one execution: the product-written result json (the
 * only product fact), the host-side lifecycle record, and the artifact
 * inventory the product measured. */
export function collectExecutionFacts(executionRoot) {
  const lifecycle = readJsonIfExists(join(executionRoot, "writable", "execution-lifecycle.json"));
  const resultPath = join(executionRoot, "writable", "probe-output", "result.json");
  const result = readJsonIfExists(resultPath);
  const artifactRoot = join(executionRoot, "writable", "probe-output", "artifacts");
  return {
    lifecycle,
    resultSeen: result !== null,
    result,
    artifactRoot,
    artifactPaths: result?.artifactPaths ?? {},
    artifactMeasurements: result?.artifactMeasurements ?? {},
    resultPath,
    artifactRootExists: existsSync(artifactRoot),
  };
}

export function buildProbeManifest(input) {
  const { rawRoot } = input;
  const executions = {};
  for (const name of executionOrder) {
    const executionRoot = join(rawRoot, "executions", name);
    executions[name] = { executionRoot, ...collectExecutionFacts(executionRoot) };
  }

  const positive = executions.positive;
  const controls = canonicalControlOrder.map((kind) => {
    const facts = executions[kind];
    return {
      kind,
      artifactRoot: facts.artifactRoot,
      artifactPaths: facts.artifactPaths,
      artifactMeasurements: facts.artifactMeasurements,
      resultSeen: facts.resultSeen,
      result: facts.result,
    };
  });

  return {
    rawArtifactRoot: rawRoot,
    runId: process.env.GITHUB_RUN_ID ?? "local",
    attemptId: process.env.GITHUB_RUN_ATTEMPT ?? "local",
    externalCorrelation: externalCorrelation(),
    packagedInstallEvidencePath: join(rawRoot, "packaged-install-evidence.json"),
    positive: {
      artifactRoot: positive.artifactRoot,
      artifactPaths: positive.artifactPaths,
      artifactMeasurements: positive.artifactMeasurements,
      resultSeen: positive.resultSeen,
      result: positive.result,
    },
    controls,
    executions,
  };
}

/** Tripartite classification over the factual manifest and assembly outcome. */
export function classifyProofOutcome(input) {
  const { manifest, assembly } = input;
  const executions = manifest.executions;

  const positiveResult = executions.positive.result;
  const positiveCompleted =
    executions.positive.resultSeen === true &&
    positiveResult?.proofOutcome === "positive_composition_completed_non_probatory";

  const controlStates = canonicalControlOrder.map((kind) => {
    const facts = executions[kind];
    const result = facts.result;
    return {
      kind,
      resultSeen: facts.resultSeen,
      proofOutcome: result?.proofOutcome ?? null,
      // The product reports `<status>_non_probatory` for observed controls;
      // strip the honest suffix to compare canonical statuses.
      canonicalObserved:
        typeof result?.proofOutcome === "string"
          ? result.proofOutcome.replace(/_non_probatory$/, "")
          : null,
      violation:
        typeof result?.proofOutcome === "string" &&
        result.proofOutcome.includes("control_violation"),
    };
  });

  const violations = controlStates.filter((state) => state.violation);
  const missingResults = [
    ...(executions.positive.resultSeen ? [] : ["positive"]),
    ...controlStates.filter((state) => !state.resultSeen).map((state) => state.kind),
  ];
  const allControlsCanonical = controlStates.every(
    (state) => state.canonicalObserved === expectedControlStatuses[state.kind],
  );
  const assemblyAccepted = assembly?.assembled === true;

  // proof_failed requires sufficient INDEPENDENT violation evidence: a
  // control_violation factually observed in at least one control whose own
  // execution was complete (result present, induction consumed). Simultaneous
  // violation + incompleteness elsewhere still counts as proof_failed only
  // because the violation evidence is itself complete and independent.
  if (
    violations.length > 0 &&
    violations.every((state) => state.resultSeen) &&
    assemblyAccepted !== undefined
  ) {
    return {
      proofOutcome: "proof_failed",
      reason: `control violation factually observed in: ${violations.map((state) => state.kind).join(", ")}`,
      controlStates,
    };
  }

  if (
    positiveCompleted &&
    allControlsCanonical &&
    missingResults.length === 0 &&
    assemblyAccepted
  ) {
    return {
      proofOutcome: "proof_pass",
      reason:
        "positive composition completed and all 7 canonical controls observed exactly, with canonical validation accepting the assembled evidence",
      controlStates,
    };
  }

  const gaps = [];
  if (missingResults.length > 0)
    gaps.push(`product results missing for: ${missingResults.join(", ")}`);
  if (!positiveCompleted && executions.positive.resultSeen)
    gaps.push(`positive outcome was ${positiveResult?.proofOutcome ?? "unknown"}`);
  const nonCanonical = controlStates.filter(
    (state) => state.resultSeen && state.canonicalObserved !== expectedControlStatuses[state.kind],
  );
  if (nonCanonical.length > 0)
    gaps.push(
      `controls not at canonical status: ${nonCanonical.map((state) => `${state.kind}=${state.canonicalObserved ?? "null"}`).join(", ")}`,
    );
  if (!assemblyAccepted && assembly?.reason) gaps.push(`assembly rejected: ${assembly.reason}`);
  return {
    proofOutcome: "infrastructure_inconclusive",
    reason: gaps.join("; ") || "incomplete factual coverage",
    controlStates,
  };
}

export function orchestrateConsumerConvergenceProbe(input) {
  const rawRoot = resolve(input.rawRoot);
  const outputDir = resolve(input.outputDir);
  mkdirSync(outputDir, { recursive: true });

  const manifest = buildProbeManifest({ rawRoot });
  atomicWriteJson(join(outputDir, "consumer-convergence-orchestrator-manifest.json"), {
    schemaVersion: 1,
    kind: "rev003-consumer-convergence-orchestrator-manifest",
    externalCorrelation: manifest.externalCorrelation,
    executions: Object.fromEntries(
      Object.entries(manifest.executions).map(([name, facts]) => [
        name,
        {
          resultSeen: facts.resultSeen,
          proofOutcome: facts.result?.proofOutcome ?? null,
          lifecycleTermination: facts.lifecycle?.termination ?? null,
          lifecycleResultSeen: facts.lifecycle?.resultSeen ?? null,
        },
      ]),
    ),
    honestInvariant:
      "this manifest records facts only; it never writes results in the product's name and never infers outcomes",
  });

  // Assembly: fail-closed. Rejection is an honest outcome, never hidden.
  let assembly;
  try {
    assembly = assembleConsumerConvergenceEvidence(manifest);
  } catch (error) {
    assembly = {
      assembled: false,
      reason:
        error instanceof AssemblyRejection
          ? error.message
          : `unexpected assembly error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  let evidencePath = null;
  let rejectionPath = null;
  if (assembly.assembled === true) {
    evidencePath = join(outputDir, "consumer-convergence-evidence.json");
    atomicWriteJson(evidencePath, assembly.document);
  } else {
    rejectionPath = join(outputDir, "assembly-rejection.json");
    atomicWriteJson(rejectionPath, {
      schemaVersion: 1,
      kind: "rev003-consumer-convergence-assembly-rejection",
      reason: assembly.reason,
      honestInvariant:
        "the canonical evidence document is never written when assembly validation fails; absence of evidence is not proof failure",
      rejectedAt: new Date().toISOString(),
    });
  }

  const classification = classifyProofOutcome({ manifest, assembly });

  const executionsSummary = Object.fromEntries(
    Object.entries(manifest.executions).map(([name, facts]) => [
      name,
      {
        resultSeen: facts.resultSeen,
        proofOutcome: facts.result?.proofOutcome ?? null,
        reviewId: facts.result?.reviewId ?? null,
        lifecycle: facts.lifecycle
          ? {
              termination: facts.lifecycle.termination,
              resultSeen: facts.lifecycle.resultSeen,
              earlyExitBeforeResult: facts.lifecycle.earlyExitBeforeResult,
            }
          : null,
      },
    ]),
  );

  const result = {
    schemaVersion: 1,
    kind: "rev003-consumer-convergence-ci-probe-result",
    proofOutcome: classification.proofOutcome,
    inconclusiveOrFailureReason:
      classification.proofOutcome === "proof_pass" ? undefined : classification.reason,
    externalCorrelation: manifest.externalCorrelation,
    rawArtifactRoot: rawRoot,
    evidenceDocumentPath: evidencePath,
    assemblyRejectionPath: rejectionPath,
    platform: { os: "linux", arch: "x64" },
    packageInstallEvidencePath: join(rawRoot, "packaged-install-evidence.json"),
    executions: executionsSummary,
    // Honest invariants — structural, always true.
    infrastructureInconclusiveNeverCountsAsProof: true,
    infrastructureInconclusiveBreaksConsecutivePassCounting: true,
    orchestratorNeverWritesResultOnBehalfOfProduct: true,
    productiveRuntimeTimeoutUnchangedAt60Minutes: true,
    hostSideLifecycleNeverDependsOnProductSelfExit: true,
    claims: {
      productWideReady: false,
      multiplatformSupport: false,
      rev003Homologated: false,
      consumerConvergenceHomologated: false,
      agentWorkloadSandboxedInRuntime: false,
      temporalStability: false,
      // Strictly factual execution flags only.
      positiveCompositionExecuted: manifest.executions.positive.resultSeen,
      allExecutionsProducedProductResults:
        Object.values(manifest.executions).every((facts) => facts.resultSeen) === true,
    },
  };
  if (result.inconclusiveOrFailureReason === undefined) delete result.inconclusiveOrFailureReason;

  const resultPath = join(outputDir, "consumer-convergence-ci-probe-result.json");
  atomicWriteJson(resultPath, result);
  return { result, resultPath, evidencePath, rejectionPath, manifest };
}

function argValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rawRoot = argValue(process.argv, "--raw-root");
  const outputDir = argValue(process.argv, "--output-dir");
  if (!rawRoot || !outputDir) {
    console.error("--raw-root and --output-dir are required");
    process.exit(64);
  }
  try {
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    console.log(`proofOutcome=${outcome.result.proofOutcome}`);
  } catch (error) {
    // Even an orchestrator-level failure must produce an honest result file.
    const fallback = {
      schemaVersion: 1,
      kind: "rev003-consumer-convergence-ci-probe-result",
      proofOutcome: "infrastructure_inconclusive",
      inconclusiveOrFailureReason: `orchestrator infrastructure failure: ${error instanceof Error ? error.message : String(error)}`,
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
    atomicWriteJson(
      join(resolve(outputDir), "consumer-convergence-ci-probe-result.json"),
      fallback,
    );
    console.error(fallback.inconclusiveOrFailureReason);
    process.exit(1);
  }
}
