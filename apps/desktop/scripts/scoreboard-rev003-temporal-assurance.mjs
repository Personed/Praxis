#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { rev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";
import { validateTemporalObservation } from "./validate-rev003-temporal-assurance-contract.mjs";

function argValue(args, name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

function observationFiles(inputDir) {
  if (!existsSync(inputDir)) return [];
  const files = [];
  for (const entry of readdirSync(inputDir, { recursive: true })) {
    const path = join(inputDir, entry.toString());
    if (entry.toString().endsWith("temporal-observation.json")) files.push(path);
  }
  return files;
}

export function computeTemporalScoreboard(observations) {
  const errors = [];
  const validObservations = [];
  const seenRunIds = new Set();
  for (const [index, observation] of observations.entries()) {
    validateTemporalObservation(observation, errors, `observation-${index}`);
    if (seenRunIds.has(observation?.workflowRunId))
      errors.push(`observation-${index}: duplicate workflowRunId ${observation.workflowRunId}`);
    seenRunIds.add(observation?.workflowRunId);
    if (observation && typeof observation === "object") validObservations.push(observation);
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
    consecutive.length > 0 && consecutive.every((item) => item.validatorResult === "valid");
  const separatedInTime =
    new Set(consecutive.map((item) => item.finishedAtUtc.slice(0, 10))).size === consecutive.length;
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
      for (const file of observationFiles(directory))
        observations.push(JSON.parse(readFileSync(file, "utf8")));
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
    : observationFiles(argValue(args, "--input-dir", ".")).map((file) =>
        JSON.parse(readFileSync(file, "utf8")),
      );
  const scoreboard = computeTemporalScoreboard(observations);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(scoreboard, null, 2)}\n`);
  console.log(JSON.stringify(scoreboard, null, 2));
  process.exitCode = scoreboard.errors.length === 0 ? 0 : 1;
}
