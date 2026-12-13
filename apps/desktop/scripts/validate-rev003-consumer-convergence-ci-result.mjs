#!/usr/bin/env node
// Fail-closed validator for rev003-consumer-convergence-ci-probe-result.json.
//
// Structural and factual validation — never string-only:
// - exact shape/schemaVersion/kind;
// - proofOutcome must be one of the canonical tripartite values;
// - referenced paths must exist and be contained in the artifact trees they
//   claim;
// - proof_pass is impossible without an evidence document, complete
//   executions and assembly acceptance;
// - correlation fields must follow the ci-<run> convention;
// - honest invariants must be present and true.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";

const validOutcomes = new Set(["proof_pass", "proof_failed", "infrastructure_inconclusive"]);

function fail(errors, message) {
  errors.push(message);
}

function nonEmpty(errors, label, value) {
  if (typeof value !== "string" || value.length === 0)
    fail(errors, `${label}: non-empty string required`);
}

function containedIn(root, candidate) {
  try {
    const rootPath = realpathSync(resolve(root));
    const fullPath = realpathSync(resolve(candidate));
    return fullPath === rootPath || fullPath.startsWith(`${rootPath}${sep}`);
  } catch {
    return false;
  }
}

export function validateRev003ConsumerConvergenceCiResult(document, options = {}) {
  const errors = [];
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    return { valid: false, errors: ["result document must be an object"] };
  }
  if (document.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document.kind !== "rev003-consumer-convergence-ci-probe-result")
    fail(errors, "kind must be rev003-consumer-convergence-ci-probe-result");
  if (!validOutcomes.has(document.proofOutcome))
    fail(errors, `proofOutcome must be one of ${[...validOutcomes].join(", ")}`);

  // honest invariants — structural, must be exactly true
  for (const key of [
    "infrastructureInconclusiveNeverCountsAsProof",
    "infrastructureInconclusiveBreaksConsecutivePassCounting",
  ]) {
    if (document[key] !== true) fail(errors, `${key} must be true`);
  }

  // claims must never assert homologation/readiness
  const claims = document.claims;
  if (!claims || typeof claims !== "object") fail(errors, "claims object required");
  else {
    for (const key of [
      "productWideReady",
      "multiplatformSupport",
      "rev003Homologated",
      "consumerConvergenceHomologated",
      "agentWorkloadSandboxedInRuntime",
      "temporalStability",
    ]) {
      if (claims[key] !== false) fail(errors, `claims.${key} must remain false`);
    }
  }

  // correlation shape — required on EVERY result, including early infra
  const correlation = document.externalCorrelation;
  if (!correlation || typeof correlation !== "object" || Array.isArray(correlation)) {
    fail(errors, "externalCorrelation object required");
  } else {
    if (!/^ci-.+/.test(correlation.observationRunId ?? ""))
      fail(errors, "externalCorrelation.observationRunId must follow the ci-<run> convention");
    if (!/^ci-.+/.test(correlation.observationAttemptId ?? ""))
      fail(
        errors,
        "externalCorrelation.observationAttemptId must follow the ci-<attempt> convention",
      );
    if (correlation.nonProductiveCorrelationOnly !== true)
      fail(errors, "externalCorrelation.nonProductiveCorrelationOnly must be true");
    if (correlation.provenanceSourceOfTruth !== "consumer_convergence_productive_execution_facts")
      fail(
        errors,
        "externalCorrelation.provenanceSourceOfTruth must name the productive execution facts",
      );
  }

  // minimum spec fields on every result
  nonEmpty(errors, "rawArtifactRoot", document.rawArtifactRoot);
  if (!document.platform || document.platform.os !== "linux" || document.platform.arch !== "x64")
    fail(errors, "platform must be exactly {os:linux, arch:x64} — the probe is linux x64 scoped");
  if (
    !document.executions ||
    typeof document.executions !== "object" ||
    Array.isArray(document.executions)
  )
    fail(
      errors,
      "executions object required (empty object is honest for pre-execution infra failure)",
    );
  for (const key of [
    "orchestratorNeverWritesResultOnBehalfOfProduct",
    "productiveRuntimeTimeoutUnchangedAt60Minutes",
    "hostSideLifecycleNeverDependsOnProductSelfExit",
  ]) {
    if (document[key] !== true) fail(errors, `${key} must be true`);
  }
  if (document.proofOutcome === "proof_failed")
    nonEmpty(errors, "inconclusiveOrFailureReason", document.inconclusiveOrFailureReason);

  // factual path validation — proof_pass requires real, contained artifacts
  const artifactRoot = options.artifactRoot ?? document.rawArtifactRoot;
  if (document.proofOutcome === "proof_pass") {
    nonEmpty(errors, "evidenceDocumentPath", document.evidenceDocumentPath);
    if (typeof document.evidenceDocumentPath === "string" && document.evidenceDocumentPath) {
      if (!existsSync(document.evidenceDocumentPath))
        fail(errors, "proof_pass requires an existing evidence document");
      else {
        // Non-tautological containment: the evidence document must live inside
        // the result file's own output tree or inside the raw artifact root.
        const anchors = [];
        if (typeof options.resultPath === "string" && options.resultPath.length > 0)
          anchors.push(resolve(options.resultPath, ".."));
        if (typeof artifactRoot === "string" && artifactRoot.length > 0) anchors.push(artifactRoot);
        if (
          anchors.length > 0 &&
          !anchors.some((anchor) => containedIn(anchor, document.evidenceDocumentPath))
        )
          fail(errors, "evidenceDocumentPath escapes the probe output trees");
        // Correlation result↔evidence: the canonical filename is fixed.
        if (!document.evidenceDocumentPath.endsWith("consumer-convergence-evidence.json"))
          fail(
            errors,
            "evidenceDocumentPath must name the canonical consumer-convergence-evidence.json",
          );
      }
    }
    const executions = document.executions;
    if (!executions || typeof executions !== "object") {
      fail(errors, "proof_pass requires per-execution facts");
    } else {
      for (const name of [
        "positive",
        "bridge_unavailable",
        "malformed_runtime_payload",
        "preparation_blocked",
        "preparation_stall",
        "consumer_cancelled",
        "process_crash_and_restart",
        "lease_release_observed",
      ]) {
        if (executions[name]?.resultSeen !== true)
          fail(errors, `proof_pass requires a product result for execution ${name}`);
      }
    }
    if (document.assemblyRejectionPath)
      fail(errors, "proof_pass cannot coexist with an assembly rejection");
  }
  if (document.proofOutcome !== "proof_pass" && document.proofOutcome !== "proof_failed") {
    nonEmpty(errors, "inconclusiveOrFailureReason", document.inconclusiveOrFailureReason);
  }

  // Backend adjudication — topLevelCiIdentityForbidden: the canonical
  // evidence identity (runId/attemptId) is the probe-side measurement
  // execution identity, NEVER the raw GitHub CI identity. GitHub identity
  // belongs only in externalCorrelation. Verified factually from the evidence
  // document whenever it is readable.
  if (
    typeof document.evidenceDocumentPath === "string" &&
    document.evidenceDocumentPath.length > 0 &&
    existsSync(document.evidenceDocumentPath)
  ) {
    try {
      const evidence = JSON.parse(readFileSync(document.evidenceDocumentPath, "utf8"));
      const rawRunId = (correlation?.observationRunId ?? "").replace(/^ci-/, "");
      const rawAttemptId = (correlation?.observationAttemptId ?? "").replace(/^ci-/, "");
      if (rawRunId.length > 0 && evidence.runId === rawRunId)
        fail(
          errors,
          "topLevelCiIdentityForbidden: evidence runId is the raw CI run id — probe-side measurement identity required",
        );
      if (rawAttemptId.length > 0 && evidence.attemptId === rawAttemptId)
        fail(
          errors,
          "topLevelCiIdentityForbidden: evidence attemptId is the raw CI attempt id — probe-side measurement identity required",
        );
      if (typeof evidence.runId === "string" && !evidence.runId.startsWith("probe-"))
        fail(errors, "evidence runId must be the probe-side measurement identity (probe-*)");
    } catch {
      fail(errors, "evidence document unreadable for identity validation");
    }
  }

  return { valid: errors.length === 0, errors };
}

function argValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const path = argValue(process.argv, "--input") ?? process.argv[2];
  if (!path) {
    console.error("usage: validate-rev003-consumer-convergence-ci-result.mjs RESULT_JSON");
    process.exit(64);
  }
  let document;
  try {
    document = JSON.parse((await import("node:fs")).readFileSync(resolve(path), "utf8"));
  } catch (error) {
    console.error(
      `unreadable result json: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
  const validation = validateRev003ConsumerConvergenceCiResult(document, {
    resultPath: resolve(path),
  });
  if (!validation.valid) {
    console.error(`invalid ci probe result: ${validation.errors.join("; ")}`);
    process.exit(1);
  }
  console.log("valid");
}
