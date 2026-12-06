#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";

import { validateRev003HiddenViewFixture } from "./validate-rev003-hidden-view-contract.mjs";

function fail(errors, message) {
  errors.push(message);
}

function nonEmpty(errors, label, value) {
  if (typeof value !== "string" || value.length === 0)
    fail(errors, `${label}: must be a non-empty string`);
}

function requireFalse(errors, label, value, fields) {
  for (const field of fields)
    if (value?.[field] !== false) fail(errors, `${label}.${field}: must remain false`);
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function measureFfprobeDuration(path) {
  const output = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      path,
    ],
    { encoding: "utf8", timeout: 30_000 },
  ).trim();
  const duration = Number(output);
  if (!Number.isFinite(duration) || duration <= 0)
    throw new Error(`ffprobe returned invalid duration for ${path}`);
  return duration;
}

const artifactKeys = ["video", "trace", "screenshot", "eventLog", "manifest"];

function artifactEntries(scenario) {
  return artifactKeys.map((key) => [key, scenario?.evidencePackage?.[key]]);
}

function validateArtifactEvidenceFields(name, scenario, errors) {
  for (const [key, artifact] of artifactEntries(scenario)) {
    const label = `${name}.evidencePackage.${key}`;
    if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
      fail(errors, `${label}: artifact object missing`);
      continue;
    }
    nonEmpty(errors, `${label}.path`, artifact.path);
    if (!Number.isInteger(artifact.sizeBytes) || artifact.sizeBytes <= 0)
      fail(errors, `${label}.sizeBytes: must be a positive integer`);
    if (typeof artifact.measuredAtExecution !== "boolean")
      fail(errors, `${label}.measuredAtExecution: must be an explicit boolean`);
    if (artifact.measuredAtExecution !== true)
      fail(errors, `${label}.measuredAtExecution: hashes/sizes must be measured at execution time`);
  }
}

function containedArtifactPath(root, artifactPath) {
  if (typeof artifactPath !== "string" || artifactPath.length === 0) return null;
  if (artifactPath.startsWith("/") || artifactPath.includes("..")) return null;
  const rootPath = resolve(root);
  const fullPath = resolve(rootPath, artifactPath);
  return fullPath === rootPath || fullPath.startsWith(`${rootPath}${sep}`) ? fullPath : null;
}

function verifyArtifactBytes(name, scenario, root, errors) {
  for (const [key, artifact] of artifactEntries(scenario)) {
    const label = `${name}.evidencePackage.${key}`;
    const fullPath = containedArtifactPath(root, artifact?.path);
    if (!fullPath) {
      fail(errors, `${label}.path: must stay inside the evidence root`);
      continue;
    }
    if (!existsSync(fullPath)) {
      fail(errors, `${label}.path: artifact file missing`);
      continue;
    }
    const actualSize = statSync(fullPath).size;
    if (actualSize !== artifact.sizeBytes)
      fail(errors, `${label}.sizeBytes: expected ${artifact.sizeBytes}, measured ${actualSize}`);
    const actualHash = sha256File(fullPath);
    if (actualHash !== artifact.sha256)
      fail(errors, `${label}.sha256: expected ${artifact.sha256}, measured ${actualHash}`);
  }
}

function verifyVideoDuration(name, scenario, root, measureDuration, errors) {
  const video = scenario?.evidencePackage?.video;
  const fullPath = containedArtifactPath(root, video?.path);
  if (!fullPath || !existsSync(fullPath)) return;
  let measured;
  try {
    measured = measureDuration(fullPath);
  } catch (error) {
    fail(
      errors,
      `${name}.evidencePackage.video: independent ffprobe measurement failed: ${error.message}`,
    );
    return;
  }
  const reported = scenario.evidencePackage.ffprobeDurationSeconds;
  if (!Number.isFinite(measured) || measured <= 0) {
    fail(errors, `${name}.evidencePackage.video: independent duration must be positive`);
    return;
  }
  if (Math.abs(measured - reported) > 0.08)
    fail(
      errors,
      `${name}.evidencePackage.ffprobeDurationSeconds: reported ${reported}, independently measured ${measured}`,
    );
}

function validateEvidenceScenario(scenario, index, document, errors) {
  const name = scenario?.hiddenTransition?.hiddenState ?? `scenario-${index}`;
  const structuralErrors = validateRev003HiddenViewFixture(
    name,
    scenario,
    {
      designDecisions: {
        mandatoryStopConditions: [],
      },
    },
    [],
  );
  errors.push(...structuralErrors);
  if (scenario?.fixtureKind !== "positive_hidden_continuity")
    fail(errors, `${name}.fixtureKind: evidence scenarios must be positive_hidden_continuity`);
  validateArtifactEvidenceFields(name, scenario, errors);
  if (scenario?.evidencePackage?.manifest?.runId !== document.runId)
    fail(errors, `${name}.evidencePackage.manifest.runId: must match top-level runId`);
  if (scenario?.evidencePackage?.manifest?.attemptId !== document.attemptId)
    fail(errors, `${name}.evidencePackage.manifest.attemptId: must match top-level attemptId`);
}

export function validateRev003HiddenViewEvidence(document, options = {}) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.evidenceKind !== "rev003-hidden-view-evidence")
    fail(errors, "evidenceKind must be rev003-hidden-view-evidence");
  if (typeof document?.status !== "string" || !document.status.includes("not_homologated"))
    fail(errors, "status must keep the evidence explicitly not_homologated");
  if (typeof document?.scope !== "string" || !document.scope.includes("Linux x64"))
    fail(errors, "scope must be explicit about Linux x64");
  if (document?.platform?.os !== "linux" || document?.platform?.arch !== "x64")
    fail(errors, "platform must be linux/x64 for this evidence slice");
  nonEmpty(errors, "runId", document?.runId);
  nonEmpty(errors, "attemptId", document?.attemptId);
  if (document?.artifactsMeasuredAtExecution !== true)
    fail(errors, "artifactsMeasuredAtExecution must remain true");
  requireFalse(errors, "claims", document?.claims, [
    "productWideReady",
    "multiplatformSupport",
    "separateWorkflowRunTemporalStability",
    "rev003Homologated",
  ]);

  const scenarios = document?.scenarios;
  if (!Array.isArray(scenarios) || scenarios.length === 0) {
    fail(errors, "scenarios: non-empty evidence list required");
  } else {
    for (const [index, scenario] of scenarios.entries())
      validateEvidenceScenario(scenario, index, document, errors);
    const states = new Set(scenarios.map((scenario) => scenario?.hiddenTransition?.hiddenState));
    for (const state of ["tab_deselected", "window_minimized", "conversation_switched"]) {
      if (!states.has(state)) fail(errors, `scenarios: missing required hidden state ${state}`);
    }
  }

  const negativeFixture = {
    fixtureKind: "negative_mandatory_stop_matrix",
    negativeControls: document?.negativeControls,
  };
  errors.push(
    ...validateRev003HiddenViewFixture(
      "negativeControls",
      negativeFixture,
      {
        designDecisions: {
          mandatoryStopConditions: [
            "close_hosting_tab",
            "close_workspace",
            "cancel_review_run",
            "complete_review_run",
            "container_removed",
          ],
        },
      },
      [],
    ),
  );

  if (options.root) {
    for (const [index, scenario] of (scenarios ?? []).entries()) {
      const name = scenario?.hiddenTransition?.hiddenState ?? `scenario-${index}`;
      verifyArtifactBytes(name, scenario, options.root, errors);
      verifyVideoDuration(
        name,
        scenario,
        options.root,
        options.measureDuration ?? measureFfprobeDuration,
        errors,
      );
    }
  }
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  if (!input) {
    console.error(
      "usage: node validate-rev003-hidden-view-evidence.mjs EVIDENCE.json [--root DIR]",
    );
    process.exit(2);
  }
  const rootIndex = process.argv.indexOf("--root");
  const root = rootIndex >= 0 ? process.argv[rootIndex + 1] : undefined;
  const result = validateRev003HiddenViewEvidence(JSON.parse(readFileSync(input, "utf8")), {
    ...(root ? { root } : {}),
  });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
