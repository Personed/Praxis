#!/usr/bin/env node

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { rev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";
import { validateRev003HiddenViewEvidence } from "./validate-rev003-hidden-view-evidence.mjs";

function readJson(path) {
  return JSON.parse(readFileSync(resolve(path), "utf8"));
}

function requireNonEmpty(value, label) {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} is required`);
  return value;
}

export function assembleHiddenViewEvidence(input) {
  const runId = requireNonEmpty(input.runId, "runId");
  const attemptId = requireNonEmpty(input.attemptId, "attemptId");
  if (!Array.isArray(input.scenarios) || input.scenarios.length === 0)
    throw new Error("at least one packaged scenario is required");
  if (!Array.isArray(input.negativeControls) || input.negativeControls.length === 0)
    throw new Error("measured negativeControls are required");
  const document = {
    schemaVersion: 1,
    evidenceKind: "rev003-hidden-view-evidence",
    status: "linux_x64_probe_evidence_not_homologated",
    scope:
      "Linux x64 scoped hidden-view evidence only; no product-wide READY, multiplatform support, temporal stability, or REV-003 homologation is claimed",
    platform: { os: "linux", arch: "x64" },
    platformScope: rev003LinuxX64OwnerScope,
    runId,
    attemptId,
    artifactsMeasuredAtExecution: true,
    claims: {
      productWideReady: false,
      multiplatformSupport: false,
      separateWorkflowRunTemporalStability: false,
      rev003Homologated: false,
    },
    scenarios: input.scenarios,
    negativeControls: input.negativeControls,
  };
  const validation = validateRev003HiddenViewEvidence(document);
  if (!validation.valid)
    throw new Error(`assembled hidden-view evidence is invalid: ${validation.errors.join("; ")}`);
  return document;
}

function parseArgs(argv) {
  const args = { scenarios: [] };
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index];
    const value = argv[index + 1];
    if (key === "--scenario") args.scenarios.push(value);
    else args[key.replace(/^--/, "")] = value;
    index += 1;
  }
  return args;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const document = assembleHiddenViewEvidence({
      runId: args["run-id"],
      attemptId: args["attempt-id"],
      scenarios: (args.scenarios ?? []).map(readJson),
      negativeControls: readJson(args["negative-controls"]),
    });
    writeFileSync(resolve(args.output), `${JSON.stringify(document, null, 2)}\n`);
    console.log(resolve(args.output));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
