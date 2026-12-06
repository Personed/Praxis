#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

import { rev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";
import { validateTemporalObservation } from "./validate-rev003-temporal-assurance-contract.mjs";

function argValue(args, name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function recursiveFiles(inputDir) {
  if (!existsSync(inputDir)) return [];
  return readdirSync(inputDir, { recursive: true }).map((entry) =>
    join(inputDir, entry.toString()),
  );
}

function observationFiles(inputDir) {
  if (!existsSync(inputDir)) return [];
  return recursiveFiles(inputDir).filter((path) => path.endsWith("temporal-observation.json"));
}

export function revalidateDownloadedTemporalArtifacts(
  directory,
  expectedManifestSha256,
  validateEvidence = (manifestPath, artifactRoot) => {
    execFileSync(
      process.execPath,
      ["apps/desktop/scripts/validate-rev003-evidence.mjs", manifestPath, "--root", artifactRoot],
      { stdio: "pipe" },
    );
  },
) {
  try {
    const manifests = recursiveFiles(directory).filter((path) => path.endsWith("manifest.json"));
    if (manifests.length !== 1) return false;
    const rootRealPath = realpathSync(directory);
    const manifestRealPath = realpathSync(manifests[0]);
    const relativeManifestPath = relative(rootRealPath, manifestRealPath);
    if (
      relativeManifestPath === ".." ||
      relativeManifestPath.startsWith(`..${sep}`) ||
      isAbsolute(relativeManifestPath)
    )
      return false;
    if (sha256File(manifestRealPath) !== expectedManifestSha256) return false;
    validateEvidence(manifestRealPath, dirname(manifestRealPath));
    return true;
  } catch {
    return false;
  }
}

export const rev003TemporalMinimumSeparationMs = 20 * 60 * 60 * 1000;

export function temporalPassSeparationSatisfied(observations) {
  for (let index = 1; index < observations.length; index += 1) {
    if (
      Date.parse(observations[index].finishedAtUtc) -
        Date.parse(observations[index - 1].finishedAtUtc) <
      rev003TemporalMinimumSeparationMs
    )
      return false;
  }
  return true;
}

export function computeTemporalScoreboard(observations) {
  const errors = [];
  const validObservations = [];
  const seenRunIds = new Set();
  for (const [index, input] of observations.entries()) {
    const observation = input?.observation ?? input;
    const artifactBytesRevalidated = input?.artifactBytesRevalidated === true;
    validateTemporalObservation(observation, errors, `observation-${index}`);
    if (observation?.classification === "proof_pass" && !artifactBytesRevalidated)
      errors.push(
        `observation-${index}: proof_pass artifact bytes were not revalidated before scoreboard`,
      );
    if (seenRunIds.has(observation?.workflowRunId))
      errors.push(`observation-${index}: duplicate workflowRunId ${observation.workflowRunId}`);
    seenRunIds.add(observation?.workflowRunId);
    if (observation && typeof observation === "object")
      validObservations.push({ ...observation, artifactBytesRevalidated });
  }
  validObservations.sort(
    (left, right) => Date.parse(left.finishedAtUtc) - Date.parse(right.finishedAtUtc),
  );
  const latest = validObservations.at(-1);
  let consecutiveProofPasses = 0;
  const consecutive = [];
  for (const observation of [...validObservations].reverse()) {
    if (observation.classification !== "proof_pass") break;
    consecutive.unshift(observation);
    consecutiveProofPasses += 1;
  }
  const sameProofSchema =
    consecutive.length > 0 &&
    consecutive.every((item) => item.proofSchema === consecutive[0]?.proofSchema);
  const sameImageDigest =
    consecutive.length > 0 &&
    consecutive.every((item) => item.imageDigest === consecutive[0]?.imageDigest);
  const artifactRevalidationValid =
    consecutive.length > 0 &&
    consecutive.every(
      (item) => item.validatorResult === "valid" && item.artifactBytesRevalidated === true,
    );
  const separatedInTime = temporalPassSeparationSatisfied(consecutive);
  const candidate =
    consecutiveProofPasses >= 5 &&
    sameProofSchema &&
    sameImageDigest &&
    artifactRevalidationValid &&
    separatedInTime;
  const state =
    errors.length > 0
      ? "inconclusive"
      : latest?.classification === "proof_failed"
        ? "regressed"
        : latest?.classification === "infrastructure_inconclusive"
          ? "inconclusive"
          : candidate
            ? "candidate_temporal_stability"
            : consecutiveProofPasses > 0
              ? "observing"
              : "insufficient_evidence";
  return {
    schemaVersion: 1,
    kind: "rev003-temporal-assurance-scoreboard",
    generatedAtUtc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    state,
    consecutiveProofPasses,
    distinctWorkflowRunIds: consecutive.map((item) => item.workflowRunId),
    sameProofSchema,
    sameImageDigest,
    artifactRevalidationValid,
    separatedInTime,
    platformScope: rev003LinuxX64OwnerScope,
    multiplatformSupport: false,
    reviewerHomologated: false,
    productWideReady: false,
    rev003Homologated: false,
    errors,
  };
}

function collectGitHubObservations(repo, workflow) {
  const runs = JSON.parse(
    execFileSync(
      "gh",
      [
        "run",
        "list",
        "--repo",
        repo,
        "--workflow",
        workflow,
        "--branch",
        "main",
        "--event",
        "schedule",
        "--limit",
        "8",
        "--json",
        "databaseId",
      ],
      { encoding: "utf8" },
    ),
  );
  const root = mkdtempSync(join(tmpdir(), "rev003-temporal-observations-"));
  const observations = [];
  try {
    for (const run of runs) {
      const directory = join(root, String(run.databaseId));
      mkdirSync(directory, { recursive: true });
      try {
        execFileSync(
          "gh",
          [
            "run",
            "download",
            String(run.databaseId),
            "--repo",
            repo,
            "--name",
            "rev003-temporal-observation",
            "--dir",
            directory,
          ],
          { stdio: "pipe" },
        );
      } catch {
        continue;
      }
      for (const file of observationFiles(directory)) {
        const observation = JSON.parse(readFileSync(file, "utf8"));
        observations.push({
          observation,
          artifactBytesRevalidated: revalidateDownloadedTemporalArtifacts(
            directory,
            observation.artifactManifestSha256,
          ),
        });
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return observations;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const output = argValue(args, "--output", "rev003-temporal-scoreboard.json");
  const observations = args.includes("--github")
    ? collectGitHubObservations(
        argValue(args, "--repo"),
        argValue(args, "--workflow", "kiri-rev003-temporal-assurance.yml"),
      )
    : observationFiles(argValue(args, "--input-dir", ".")).map((file) => {
        const observation = JSON.parse(readFileSync(file, "utf8"));
        return {
          observation,
          artifactBytesRevalidated: revalidateDownloadedTemporalArtifacts(
            argValue(args, "--input-dir", "."),
            observation.artifactManifestSha256,
          ),
        };
      });
  const scoreboard = computeTemporalScoreboard(observations);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(scoreboard, null, 2)}\n`);
  console.log(JSON.stringify(scoreboard, null, 2));
  process.exitCode = scoreboard.errors.length === 0 ? 0 : 1;
}
