#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { rev003HiddenViewRequiredStates } from "./rev003-hidden-view-required-states.mjs";

const outcomes = new Set(["proof_pass", "proof_failed", "infrastructure_inconclusive"]);

function fail(errors, message) {
  errors.push(message);
}

function nonEmpty(errors, label, value) {
  if (typeof value !== "string" || value.length === 0)
    fail(errors, `${label}: non-empty string required`);
}

export function resolveRev003HiddenViewCiArtifactPath(rawArtifactRoot, artifactPath) {
  if (typeof rawArtifactRoot !== "string" || rawArtifactRoot.length === 0)
    throw new Error("rawArtifactRoot is required");
  if (typeof artifactPath !== "string" || artifactPath.length === 0)
    throw new Error("artifactPath is required");
  const root = resolve(rawArtifactRoot);
  const candidate = isAbsolute(artifactPath) ? resolve(artifactPath) : resolve(root, artifactPath);
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`))
    throw new Error("artifact path escapes rawArtifactRoot");
  return candidate;
}

function containedArtifact(errors, label, rawArtifactRoot, artifactPath) {
  nonEmpty(errors, label, artifactPath);
  if (typeof artifactPath !== "string" || artifactPath.length === 0) return;
  try {
    resolveRev003HiddenViewCiArtifactPath(rawArtifactRoot, artifactPath);
  } catch {
    fail(errors, `${label} must stay inside rawArtifactRoot`);
  }
}

function validateExternalCorrelation(document, options, errors) {
  const correlation = document?.externalCorrelation;
  if (!correlation || typeof correlation !== "object" || Array.isArray(correlation)) {
    fail(errors, "externalCorrelation: object required for CI/observation correlation");
    return;
  }
  nonEmpty(errors, "externalCorrelation.observationRunId", correlation.observationRunId);
  nonEmpty(errors, "externalCorrelation.observationAttemptId", correlation.observationAttemptId);
  if (
    typeof correlation.observationRunId === "string" &&
    correlation.observationRunId.length > 0 &&
    !correlation.observationRunId.startsWith("ci-")
  )
    fail(errors, "externalCorrelation.observationRunId: must be external CI correlation (ci-*)");
  if (
    typeof correlation.observationAttemptId === "string" &&
    correlation.observationAttemptId.length > 0 &&
    !correlation.observationAttemptId.startsWith("ci-")
  )
    fail(
      errors,
      "externalCorrelation.observationAttemptId: must be external CI correlation (ci-*)",
    );
  if (correlation.nonProductiveCorrelationOnly !== true)
    fail(errors, "externalCorrelation.nonProductiveCorrelationOnly: must remain true");
  if (correlation.provenanceSourceOfTruth !== "per_scenario_productive_execution_facts")
    fail(
      errors,
      "externalCorrelation.provenanceSourceOfTruth: must be per_scenario_productive_execution_facts",
    );
  if (
    options.expectedObservationRunId &&
    correlation.observationRunId !== options.expectedObservationRunId
  )
    fail(
      errors,
      "externalCorrelation.observationRunId: must match the GitHub Actions run correlation",
    );
  if (
    options.expectedObservationAttemptId &&
    correlation.observationAttemptId !== options.expectedObservationAttemptId
  )
    fail(
      errors,
      "externalCorrelation.observationAttemptId: must match the GitHub Actions run-attempt correlation",
    );
}

function validateScenarioFacts(document, errors) {
  const facts = document?.scenarioFacts;
  if (!Array.isArray(facts) || facts.length !== rev003HiddenViewRequiredStates.length) {
    fail(errors, "scenarioFacts: exactly one factual provenance entry per required scenario");
    return;
  }
  const states = new Set();
  const runIds = new Set();
  const attemptIds = new Set();
  const captureSessionIds = new Set();
  for (const [index, fact] of facts.entries()) {
    const label = `scenarioFacts[${index}]`;
    if (!fact || typeof fact !== "object" || Array.isArray(fact)) {
      fail(errors, `${label}: object required`);
      continue;
    }
    if (!rev003HiddenViewRequiredStates.includes(fact.hiddenState))
      fail(errors, `${label}.hiddenState: required hidden state expected`);
    else if (states.has(fact.hiddenState))
      fail(errors, `${label}.hiddenState: duplicated scenario`);
    else states.add(fact.hiddenState);
    nonEmpty(errors, `${label}.runId`, fact.runId);
    nonEmpty(errors, `${label}.attemptId`, fact.attemptId);
    nonEmpty(errors, `${label}.captureSessionId`, fact.captureSessionId);
    for (const [key, set] of [
      ["runId", runIds],
      ["attemptId", attemptIds],
      ["captureSessionId", captureSessionIds],
    ]) {
      if (typeof fact[key] === "string" && fact[key].length > 0) {
        if (set.has(fact[key])) fail(errors, `${label}.${key}: must be independent per scenario`);
        set.add(fact[key]);
      }
    }
  }
  for (const state of rev003HiddenViewRequiredStates)
    if (!states.has(state)) fail(errors, `scenarioFacts: missing required hidden state ${state}`);
}

function validateScenarioFactsAgainstEvidence(document, evidenceDocument, errors) {
  if (!evidenceDocument) return;
  const evidenceScenarios = Array.isArray(evidenceDocument?.scenarios)
    ? evidenceDocument.scenarios
    : [];
  for (const [index, fact] of (document?.scenarioFacts ?? []).entries()) {
    const scenario = evidenceScenarios.find(
      (entry) => entry?.hiddenTransition?.hiddenState === fact?.hiddenState,
    );
    const label = `scenarioFacts[${index}]`;
    if (!scenario) {
      fail(errors, `${label}: no matching evidence scenario for ${fact?.hiddenState ?? "unknown"}`);
      continue;
    }
    if (fact.runId !== scenario?.evidencePackage?.manifest?.runId)
      fail(errors, `${label}.runId: must match the evidence scenario manifest runId`);
    if (fact.attemptId !== scenario?.evidencePackage?.manifest?.attemptId)
      fail(errors, `${label}.attemptId: must match the evidence scenario manifest attemptId`);
    if (fact.captureSessionId !== scenario?.ownership?.captureSessionId)
      fail(errors, `${label}.captureSessionId: must match the evidence scenario ownership`);
  }
}

export function validateRev003HiddenViewCiResult(document, options = {}) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.kind !== "rev003-hidden-view-ci-probe-result")
    fail(errors, "kind must be rev003-hidden-view-ci-probe-result");
  if (!outcomes.has(document?.proofOutcome))
    fail(errors, "proofOutcome must be proof_pass, proof_failed or infrastructure_inconclusive");
  if (document?.runId !== undefined)
    fail(
      errors,
      "runId: top-level productive-looking identity is forbidden; use externalCorrelation",
    );
  if (document?.attemptId !== undefined)
    fail(
      errors,
      "attemptId: top-level productive-looking identity is forbidden; use externalCorrelation",
    );
  validateExternalCorrelation(document, options, errors);
  nonEmpty(errors, "rawArtifactRoot", document?.rawArtifactRoot);
  if (document?.artifactsMeasuredAtExecution !== true)
    fail(errors, "artifactsMeasuredAtExecution must remain true");
  if (document?.platform?.os !== "linux" || document?.platform?.arch !== "x64")
    fail(errors, "platform must be linux/x64");

  if (document?.proofOutcome === "proof_pass") {
    containedArtifact(
      errors,
      "evidenceDocumentPath",
      document?.rawArtifactRoot,
      document?.evidenceDocumentPath,
    );
    if (document?.reviewRunId !== undefined)
      fail(errors, "reviewRunId: singular ownership identity is forbidden; use scenarioFacts");
    if (document?.captureSessionId !== undefined)
      fail(errors, "captureSessionId: singular ownership identity is forbidden; use scenarioFacts");
    validateScenarioFacts(document, errors);
    validateScenarioFactsAgainstEvidence(document, options.evidenceDocument, errors);
    for (const key of [
      "runtimeDiagnosticsExport",
      "reviewProvenanceExport",
      "driverWindowDisplayDiagnostics",
      "displayInducibilityPreflight",
    ])
      containedArtifact(
        errors,
        `supportingArtifacts.${key}`,
        document?.rawArtifactRoot,
        document?.supportingArtifacts?.[key],
      );
    if (
      typeof document?.supportingArtifacts?.displayInducibilityPreflight === "string" &&
      !document.supportingArtifacts.displayInducibilityPreflight.endsWith(
        "display-inducibility-preflight.json",
      )
    )
      fail(
        errors,
        "supportingArtifacts.displayInducibilityPreflight must resolve to display-inducibility-preflight.json",
      );
    if (
      !Array.isArray(document?.supportingArtifacts?.negativeControlArtifacts) ||
      document.supportingArtifacts.negativeControlArtifacts.length === 0 ||
      document.supportingArtifacts.negativeControlArtifacts.some(
        (value) => typeof value !== "string" || value.length === 0,
      )
    )
      fail(errors, "supportingArtifacts.negativeControlArtifacts: non-empty path array required");
    else
      for (const [
        index,
        artifact,
      ] of document.supportingArtifacts.negativeControlArtifacts.entries())
        containedArtifact(
          errors,
          `supportingArtifacts.negativeControlArtifacts[${index}]`,
          document?.rawArtifactRoot,
          artifact,
        );
  } else {
    nonEmpty(errors, "inconclusiveOrFailureReason", document?.inconclusiveOrFailureReason);
    if (document?.evidenceDocumentPath !== undefined)
      fail(errors, "non-pass outcome must not present an evidence document");
  }
  if (document?.proofOutcome === "infrastructure_inconclusive") {
    for (const key of [
      "infrastructureInconclusiveNeverCountsAsProof",
      "infrastructureInconclusiveBreaksConsecutivePassCounting",
    ])
      if (document?.[key] !== true) fail(errors, `${key} must remain true`);
  }
  for (const key of [
    "productWideReady",
    "multiplatformSupport",
    "rev003Homologated",
    "hiddenViewHomologated",
    "temporalStability",
  ])
    if (document?.claims?.[key] !== false) fail(errors, `claims.${key} must remain false`);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  if (!input) {
    console.error("usage: node validate-rev003-hidden-view-ci-result.mjs RESULT.json");
    process.exit(2);
  }
  const result = validateRev003HiddenViewCiResult(JSON.parse(readFileSync(input, "utf8")), {
    expectedObservationRunId: process.env.GITHUB_RUN_ID
      ? `ci-${process.env.GITHUB_RUN_ID}`
      : undefined,
    expectedObservationAttemptId: process.env.GITHUB_RUN_ATTEMPT
      ? `ci-${process.env.GITHUB_RUN_ATTEMPT}`
      : undefined,
  });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
