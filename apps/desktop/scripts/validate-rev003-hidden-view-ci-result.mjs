#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";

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

export function validateRev003HiddenViewCiResult(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.kind !== "rev003-hidden-view-ci-probe-result")
    fail(errors, "kind must be rev003-hidden-view-ci-probe-result");
  if (!outcomes.has(document?.proofOutcome))
    fail(errors, "proofOutcome must be proof_pass, proof_failed or infrastructure_inconclusive");
  nonEmpty(errors, "runId", document?.runId);
  nonEmpty(errors, "attemptId", document?.attemptId);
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
    nonEmpty(errors, "reviewRunId", document?.reviewRunId);
    nonEmpty(errors, "captureSessionId", document?.captureSessionId);
    for (const key of [
      "runtimeDiagnosticsExport",
      "reviewProvenanceExport",
      "driverWindowDisplayDiagnostics",
    ])
      containedArtifact(
        errors,
        `supportingArtifacts.${key}`,
        document?.rawArtifactRoot,
        document?.supportingArtifacts?.[key],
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
  const result = validateRev003HiddenViewCiResult(JSON.parse(readFileSync(input, "utf8")));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
