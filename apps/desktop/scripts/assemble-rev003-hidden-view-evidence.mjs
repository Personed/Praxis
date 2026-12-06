#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve, sep } from "node:path";

import { rev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";
import { validateRev003HiddenViewEvidence } from "./validate-rev003-hidden-view-evidence.mjs";

const artifactKeys = ["video", "trace", "screenshot", "eventLog", "manifest"];

function readJson(path) {
  return JSON.parse(readFileSync(resolve(path), "utf8"));
}

function requireNonEmpty(value, label) {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} is required`);
  return value;
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function containedFile(root, artifactPath, label) {
  if (typeof artifactPath !== "string" || artifactPath.length === 0)
    throw new Error(`${label}.path must be non-empty`);
  if (artifactPath.startsWith("/") || artifactPath.includes(".."))
    throw new Error(`${label}.path escapes its artifact root`);
  const rootPath = realpathSync(resolve(root));
  const fullPath = realpathSync(resolve(rootPath, artifactPath));
  if (fullPath !== rootPath && !fullPath.startsWith(`${rootPath}${sep}`))
    throw new Error(`${label}.path escapes its artifact root`);
  return fullPath;
}

function verifiedSourceFile(artifactRoot, artifact, label) {
  const source = containedFile(artifactRoot, artifact?.path, label);
  if (!existsSync(source)) throw new Error(`${label}.path artifact file missing`);
  const sizeBytes = statSync(source).size;
  const sha256 = sha256File(source);
  if (sizeBytes !== artifact.sizeBytes || sha256 !== artifact.sha256)
    throw new Error(`${label} source bytes do not match packaged metadata`);
  return { source, sizeBytes, sha256 };
}

function copyScenarioArtifacts(entry, index, evidenceRoot) {
  const scenario = entry.scenario;
  const hiddenState = scenario?.hiddenTransition?.hiddenState;
  if (typeof hiddenState !== "string" || hiddenState.length === 0)
    throw new Error(`scenarios[${index}].hiddenTransition.hiddenState is required`);
  const copied = structuredClone(scenario);
  const usedTargets = new Set();
  for (const key of artifactKeys) {
    const artifact = scenario.evidencePackage?.[key];
    if (!artifact || typeof artifact !== "object")
      throw new Error(`scenarios[${index}].evidencePackage.${key} is required`);
    const label = `scenarios[${index}].evidencePackage.${key}`;
    const measured = verifiedSourceFile(entry.artifactRoot, artifact, label);
    const targetRel = `scenarios/${index}/${artifact.path}`;
    if (usedTargets.has(targetRel))
      throw new Error(`${label}.path collides inside the evidence root`);
    usedTargets.add(targetRel);
    const target = resolve(evidenceRoot, targetRel);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(measured.source, target);
    copied.evidencePackage[key] = {
      ...artifact,
      path: targetRel,
      sha256: sha256File(target),
      sizeBytes: statSync(target).size,
      measuredAtExecution: true,
    };
  }
  return copied;
}

function scenarioEntry(value, index) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`scenarios[${index}] must contain scenario and artifactRoot`);
  if (typeof value.artifactRoot !== "string" || value.artifactRoot.length === 0)
    throw new Error(`scenarios[${index}].artifactRoot is required`);
  if (!value.scenario || typeof value.scenario !== "object" || Array.isArray(value.scenario))
    throw new Error(`scenarios[${index}].scenario is required`);
  return value;
}

export function assembleHiddenViewEvidence(input) {
  const runId = requireNonEmpty(input.runId, "runId");
  const attemptId = requireNonEmpty(input.attemptId, "attemptId");
  const evidenceRoot = requireNonEmpty(input.evidenceRoot, "evidenceRoot");
  if (!Array.isArray(input.scenarios) || input.scenarios.length === 0)
    throw new Error("at least one packaged scenario is required");
  if (!Array.isArray(input.negativeControls) || input.negativeControls.length === 0)
    throw new Error("measured negativeControls are required");
  mkdirSync(evidenceRoot, { recursive: true });
  const scenarios = input.scenarios.map((entry, index) =>
    copyScenarioArtifacts(scenarioEntry(entry, index), index, evidenceRoot),
  );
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
    scenarios,
    negativeControls: input.negativeControls,
  };
  const validation = validateRev003HiddenViewEvidence(document, {
    root: evidenceRoot,
    ...(input.validationOptions ?? {}),
  });
  if (!validation.valid)
    throw new Error(`assembled hidden-view evidence is invalid: ${validation.errors.join("; ")}`);
  if (input.outputPath)
    writeFileSync(resolve(input.outputPath), `${JSON.stringify(document, null, 2)}\n`);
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
    assembleHiddenViewEvidence({
      runId: args["run-id"],
      attemptId: args["attempt-id"],
      evidenceRoot: args["evidence-root"],
      outputPath: args.output,
      scenarios: (args.scenarios ?? []).map((path) => ({
        artifactRoot: dirname(resolve(path)),
        scenario: readJson(path),
      })),
      negativeControls: readJson(args["negative-controls"]),
    });
    console.log(resolve(args.output));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
