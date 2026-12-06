#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";

import { rev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";
import { validateRev003ConsumerConvergenceEvidence } from "./validate-rev003-consumer-convergence-evidence.mjs";

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function containedPath(root, artifactPath) {
  if (typeof artifactPath !== "string" || artifactPath.length === 0)
    throw new Error("artifact path must be non-empty");
  if (artifactPath.startsWith("/") || artifactPath.includes(".."))
    throw new Error("artifact path escapes the evidence root");
  const rootPath = realpathSync(resolve(root));
  const fullPath = realpathSync(resolve(rootPath, artifactPath));
  if (fullPath !== rootPath && !fullPath.startsWith(`${rootPath}${sep}`))
    throw new Error("artifact path escapes the evidence root");
  return fullPath;
}

function requireObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} is required`);
  return value;
}

function measureArtifacts(root, artifacts) {
  if (!Array.isArray(artifacts) || artifacts.length === 0)
    throw new Error("artifacts must be a non-empty measured artifact descriptor list");
  const seen = new Set();
  return artifacts.map((artifact, index) => {
    requireObject(artifact, `artifacts[${index}]`);
    for (const key of ["ref", "role", "path", "contentType"]) {
      if (typeof artifact[key] !== "string" || artifact[key].length === 0)
        throw new Error(`artifacts[${index}].${key} must be non-empty`);
    }
    if (seen.has(artifact.ref)) throw new Error(`duplicate artifact ref ${artifact.ref}`);
    seen.add(artifact.ref);
    const fullPath = containedPath(root, artifact.path);
    if (!existsSync(fullPath)) throw new Error(`artifact missing: ${artifact.path}`);
    return {
      ref: artifact.ref,
      role: artifact.role,
      path: artifact.path,
      sha256: sha256File(fullPath),
      sizeBytes: statSync(fullPath).size,
      measuredAtExecution: true,
      contentType: artifact.contentType,
    };
  });
}

export function assembleConsumerConvergenceEvidence(input) {
  requireObject(input, "input");
  for (const key of ["root", "runId", "attemptId"]) {
    if (typeof input[key] !== "string" || input[key].length === 0)
      throw new Error(`${key} is required`);
  }
  const document = {
    schemaVersion: 1,
    evidenceKind: "rev003-consumer-convergence-evidence",
    status: "linux_x64_probe_evidence_not_homologated",
    scope:
      "Linux x64 scoped consumer-convergence evidence only; no product-wide READY, multiplatform support, REV-003 homologation, temporal stability, or agent workload sandboxing is claimed",
    platform: { os: "linux", arch: "x64" },
    platformScope: rev003LinuxX64OwnerScope,
    runId: input.runId,
    attemptId: input.attemptId,
    artifactsMeasuredAtExecution: true,
    artifactIndex: measureArtifacts(input.root, input.artifacts),
    positiveEvidence: requireObject(input.positiveEvidence, "positiveEvidence"),
    provenance: requireObject(input.provenance, "provenance"),
    negativeControls: input.negativeControls,
    reviewResultIntegrity: {
      runtimeFailureNeverProducesReviewIssuesAsReviewResult: true,
      infrastructureFailureIsNotProofFailure: true,
      infrastructureFailureIsNotProofPass: true,
      controlledModelOutputIsNotProductModelQualityEvidence: true,
    },
    claims: {
      productWideReady: false,
      multiplatformSupport: false,
      rev003Homologated: false,
      agentWorkloadSandboxedInRuntime: false,
      consumerConvergenceHomologated: false,
    },
  };
  const validation = validateRev003ConsumerConvergenceEvidence(document, { root: input.root });
  if (!validation.valid)
    throw new Error(
      `assembled consumer evidence failed canonical validation: ${validation.errors.join("; ")}`,
    );
  if (input.outputPath)
    writeFileSync(resolve(input.outputPath), `${JSON.stringify(document, null, 2)}\n`);
  return document;
}

function argValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const inputPath = argValue(process.argv, "--input");
    if (!inputPath) throw new Error("--input is required");
    const input = JSON.parse(readFileSync(resolve(inputPath), "utf8"));
    if (!input.outputPath && argValue(process.argv, "--output"))
      input.outputPath = argValue(process.argv, "--output");
    const document = assembleConsumerConvergenceEvidence(input);
    if (!input.outputPath) console.log(JSON.stringify(document, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
