#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { rev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";

function argValue(args, name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function findManifest(root) {
  if (!root || !existsSync(root)) return null;
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.shift();
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (entry === "manifest.json" && statSync(path).isFile()) return path;
      if (statSync(path).isDirectory()) pending.push(path);
    }
  }
  return null;
}

export function classifyTemporalObservation({ harnessExitCode, validatorExitCode, report }) {
  if (harnessExitCode === 0 && validatorExitCode === 0) return "proof_pass";
  if (harnessExitCode === 0) return "proof_failed";
  const reportText = report ? JSON.stringify(report) : "";
  const attemptedBrowserMediaProof =
    reportText.includes("run_rev003_browser_media_proof") ||
    reportText.includes("browserCapture") ||
    reportText.includes("mediaExport");
  return attemptedBrowserMediaProof ? "proof_failed" : "infrastructure_inconclusive";
}

export function writeTemporalObservation(options) {
  const report = existsSync(options.reportPath)
    ? JSON.parse(readFileSync(options.reportPath, "utf8"))
    : null;
  const manifestPath = findManifest(options.evidenceDir);
  const manifest = manifestPath ? JSON.parse(readFileSync(manifestPath, "utf8")) : null;
  const classification = classifyTemporalObservation({
    harnessExitCode: options.harnessExitCode,
    validatorExitCode: options.validatorExitCode,
    report,
  });
  const observation = {
    workflowRunId: options.workflowRunId,
    workflowRunAttempt: options.workflowRunAttempt,
    startedAtUtc: options.startedAtUtc,
    finishedAtUtc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    commitSha: options.commitSha,
    proofSchema: options.proofSchema,
    imageDigest:
      manifest?.imageDigest ??
      report?.operation?.imageDigest ??
      report?.operation?.image_digest ??
      options.imageDigest,
    kiriVersion:
      manifest?.kiriVersion ??
      report?.operation?.artifactVersion ??
      report?.operation?.artifact_version ??
      options.kiriVersion,
    classification,
    validatorResult: options.validatorExitCode === 0 ? "valid" : "failed",
    artifactManifestSha256: manifestPath ? sha256File(manifestPath) : "0".repeat(64),
    platformScope: rev003LinuxX64OwnerScope,
    workflowConclusionOnly: false,
  };
  mkdirSync(dirname(options.outputPath), { recursive: true });
  writeFileSync(options.outputPath, `${JSON.stringify(observation, null, 2)}\n`);
  return observation;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const observation = writeTemporalObservation({
    outputPath: argValue(args, "--output"),
    reportPath: argValue(args, "--report"),
    evidenceDir: argValue(args, "--evidence-dir"),
    workflowRunId: Number(argValue(args, "--workflow-run-id")),
    workflowRunAttempt: Number(argValue(args, "--workflow-run-attempt", "1")),
    startedAtUtc: argValue(args, "--started-at"),
    commitSha: argValue(args, "--commit-sha"),
    proofSchema: argValue(args, "--proof-schema", "rev003-runtime-manager-productive-v1"),
    imageDigest: argValue(args, "--image-digest"),
    kiriVersion: argValue(args, "--kiri-version", "0.3.0"),
    harnessExitCode: Number(argValue(args, "--harness-exit", "1")),
    validatorExitCode: Number(argValue(args, "--validator-exit", "1")),
  });
  console.log(JSON.stringify(observation, null, 2));
  if (observation.classification !== "proof_pass") process.exitCode = 1;
}
