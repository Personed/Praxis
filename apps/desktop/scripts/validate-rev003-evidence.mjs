#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

const requiredEnvironmentFields = [
  "os",
  "arch",
  "kiriVersion",
  "imageDigest",
  "chromium",
  "agentBrowser",
  "networkPolicy",
  "browserArgs",
  "effectiveUser",
  "sharedMemory",
];

function fail(errors, message) {
  errors.push(message);
}

function artifactMap(variant) {
  return new Map((variant.artifacts ?? []).map((artifact) => [artifact.kind, artifact]));
}

function safeArtifactPath(path) {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    !isAbsolute(path) &&
    !path.split(/[\\/]+/).includes("..")
  );
}

function realpathOrNull(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function pathInside(root, path) {
  const relativePath = relative(root, path);
  return (
    relativePath === "" ||
    (relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
  );
}

function measureArtifact(root, artifact) {
  if (!root || !safeArtifactPath(artifact.path)) return null;
  const fullPath = join(root, artifact.path);
  if (!existsSync(fullPath)) return { missing: true };
  const resolvedRoot = realpathOrNull(root);
  const resolvedArtifact = realpathOrNull(fullPath);
  if (!resolvedRoot || !resolvedArtifact) return { missing: true };
  if (!pathInside(resolvedRoot, resolvedArtifact)) return { escapesRoot: true };
  try {
    const bytes = readFileSync(resolvedArtifact);
    return {
      bytes: statSync(resolvedArtifact).size,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } catch {
    return { missing: true };
  }
}

function validateArtifact(errors, variantName, kind, artifact, runId, attemptId, artifactRoot) {
  if (!artifact) {
    fail(errors, `${variantName}: missing ${kind} artifact`);
    return;
  }
  if (typeof artifact.path !== "string" || artifact.path.length === 0)
    fail(errors, `${variantName}/${kind}: path missing`);
  if (!/^[0-9a-f]{64}$/.test(artifact.sha256 ?? ""))
    fail(errors, `${variantName}/${kind}: sha256 must be lowercase hex`);
  if (!Number.isSafeInteger(artifact.bytes) || artifact.bytes < 1)
    fail(errors, `${variantName}/${kind}: bytes must be positive`);
  if (artifact.runId !== runId || artifact.attemptId !== attemptId)
    fail(errors, `${variantName}/${kind}: artifact is not tied to the same run/attempt`);
  if (artifactRoot) {
    if (!safeArtifactPath(artifact.path)) {
      fail(errors, `${variantName}/${kind}: path must stay inside the evidence root`);
    } else {
      const measured = measureArtifact(artifactRoot, artifact);
      if (measured?.missing) fail(errors, `${variantName}/${kind}: artifact file missing`);
      else if (measured?.escapesRoot)
        fail(errors, `${variantName}/${kind}: path escapes the evidence root through a symlink`);
      else if (
        measured &&
        (measured.sha256 !== artifact.sha256 || measured.bytes !== artifact.bytes)
      )
        fail(errors, `${variantName}/${kind}: measured hash/size do not match manifest`);
    }
  }
}

export function validateRev003EvidenceManifest(manifest, options = {}) {
  const artifactRoot = options.artifactRoot;
  const errors = [];
  if (manifest?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (typeof manifest?.runId !== "string" || manifest.runId.length === 0)
    fail(errors, "runId missing");
  if (typeof manifest?.attemptId !== "string" || manifest.attemptId.length === 0)
    fail(errors, "attemptId missing");
  if (manifest?.fixture !== "persistence-after-reload")
    fail(errors, "fixture must be persistence-after-reload");
  if (manifest?.export?.completedBeforeContainerRemoval !== true)
    fail(errors, "evidence export must complete before container removal");

  for (const field of requiredEnvironmentFields) {
    if (
      typeof manifest?.environment?.[field] !== "string" ||
      manifest.environment[field].length === 0
    )
      fail(errors, `environment.${field} missing`);
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(manifest?.environment?.imageDigest ?? ""))
    fail(errors, "environment.imageDigest must be an OCI sha256 digest");

  const variants = Array.isArray(manifest?.variants) ? manifest.variants : [];
  const byName = new Map(variants.map((variant) => [variant.name, variant]));
  for (const [name, expectedOutcome] of [
    ["baseline", "pass"],
    ["defective", "fail"],
  ]) {
    const variant = byName.get(name);
    if (!variant) {
      fail(errors, `${name} variant missing; every proof must exercise both variants`);
      continue;
    }
    if (variant.expectedOutcome !== expectedOutcome || variant.observedOutcome !== expectedOutcome)
      fail(errors, `${name} must expect and observe ${expectedOutcome}`);
    if (!Array.isArray(variant.assertions) || variant.assertions.length === 0)
      fail(errors, `${name}: assertions missing`);
    if (name === "defective" && variant.defectDetection?.detected !== true)
      fail(errors, "defective variant must record detected defect");

    const artifacts = artifactMap(variant);
    for (const kind of ["screenshot", "video", "trace", "report"])
      validateArtifact(
        errors,
        name,
        kind,
        artifacts.get(kind),
        manifest.runId,
        manifest.attemptId,
        artifactRoot,
      );

    const video = artifacts.get("video");
    if (video) {
      if (video.finalized !== true) fail(errors, `${name}/video: not finalized`);
      if (video.includesFinalCheckpoint !== true)
        fail(errors, `${name}/video: final checkpoint not included`);
      if (video.playableVerified !== true) fail(errors, `${name}/video: playback not verified`);
    }
    const trace = artifacts.get("trace");
    if (trace?.sameExecution !== true)
      fail(errors, `${name}/trace: must correspond to the same execution`);
  }

  if (variants.length !== 2)
    fail(errors, "exactly baseline and defective variants are required for the initial fixture");

  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const rootIndex = process.argv.indexOf("--root");
  const artifactRoot = rootIndex >= 0 ? process.argv[rootIndex + 1] : undefined;
  if (!input) {
    console.error("usage: node validate-rev003-evidence.mjs MANIFEST.json [--root EVIDENCE_DIR]");
    process.exit(2);
  }
  const result = validateRev003EvidenceManifest(JSON.parse(readFileSync(input, "utf8")), {
    artifactRoot,
  });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
