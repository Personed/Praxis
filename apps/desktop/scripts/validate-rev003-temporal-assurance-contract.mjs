#!/usr/bin/env node

import { readFileSync } from "node:fs";

import { validateRev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";

function fail(errors, message) {
  errors.push(message);
}

function isIsoUtc(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

export function validateTemporalObservation(observation, errors, label = "observation") {
  if (!observation || typeof observation !== "object" || Array.isArray(observation)) {
    fail(errors, `${label}: object required`);
    return;
  }
  if (!Number.isSafeInteger(observation.workflowRunId) || observation.workflowRunId <= 0)
    fail(errors, `${label}.workflowRunId: positive integer required`);
  if (!Number.isSafeInteger(observation.workflowRunAttempt) || observation.workflowRunAttempt <= 0)
    fail(errors, `${label}.workflowRunAttempt: positive integer required`);
  if (!isIsoUtc(observation.startedAtUtc) || !isIsoUtc(observation.finishedAtUtc))
    fail(errors, `${label}: startedAtUtc/finishedAtUtc must be ISO UTC timestamps`);
  else if (Date.parse(observation.finishedAtUtc) <= Date.parse(observation.startedAtUtc))
    fail(errors, `${label}.finishedAtUtc: must be after startedAtUtc`);
  if (!/^[0-9a-f]{40}$/.test(observation.commitSha ?? ""))
    fail(errors, `${label}.commitSha: 40 lowercase hex characters required`);
  for (const field of ["proofSchema", "imageDigest", "kiriVersion", "validatorResult"])
    if (typeof observation[field] !== "string" || observation[field].length === 0)
      fail(errors, `${label}.${field}: non-empty string required`);
  if (!observation.imageDigest?.startsWith("sha256:"))
    fail(errors, `${label}.imageDigest: sha256 digest required`);
  if (!/^[0-9a-f]{64}$/.test(observation.artifactManifestSha256 ?? ""))
    fail(errors, `${label}.artifactManifestSha256: 64 lowercase hex characters required`);
  validateRev003LinuxX64OwnerScope(observation.platformScope, errors, `${label}.platformScope`);
  if (
    !["proof_pass", "proof_failed", "infrastructure_inconclusive"].includes(
      observation.classification,
    )
  )
    fail(
      errors,
      `${label}.classification: must be proof_pass, proof_failed or infrastructure_inconclusive`,
    );
  if (observation.classification === "proof_pass" && observation.validatorResult !== "valid")
    fail(errors, `${label}.validatorResult: proof_pass requires valid independent validation`);
  if (observation.workflowConclusionOnly === true)
    fail(errors, `${label}: workflow conclusion alone cannot be evidence`);
}

export function validateTemporalScoreboard(scoreboard, errors, label = "scoreboard") {
  if (!scoreboard || typeof scoreboard !== "object" || Array.isArray(scoreboard)) {
    fail(errors, `${label}: object required`);
    return;
  }
  validateRev003LinuxX64OwnerScope(scoreboard.platformScope, errors, `${label}.platformScope`);
  if (scoreboard.multiplatformSupport !== false)
    fail(errors, `${label}.multiplatformSupport: must remain false`);
  if (
    ![
      "insufficient_evidence",
      "observing",
      "candidate_temporal_stability",
      "regressed",
      "inconclusive",
    ].includes(scoreboard.state)
  )
    fail(errors, `${label}.state: unknown scoreboard state`);
  if (
    !Number.isSafeInteger(scoreboard.consecutiveProofPasses) ||
    scoreboard.consecutiveProofPasses < 0
  )
    fail(errors, `${label}.consecutiveProofPasses: non-negative integer required`);
  if (
    !Array.isArray(scoreboard.distinctWorkflowRunIds) ||
    scoreboard.distinctWorkflowRunIds.length === 0
  )
    fail(errors, `${label}.distinctWorkflowRunIds: non-empty list required`);
  else if (
    new Set(scoreboard.distinctWorkflowRunIds).size !== scoreboard.distinctWorkflowRunIds.length
  )
    fail(
      errors,
      `${label}.distinctWorkflowRunIds: duplicate workflow runs cannot count as temporal evidence`,
    );
  if (scoreboard.state === "candidate_temporal_stability") {
    if (scoreboard.consecutiveProofPasses < 5)
      fail(errors, `${label}: candidate state requires at least 5 consecutive proof passes`);
    if (
      scoreboard.sameProofSchema !== true ||
      scoreboard.sameImageDigest !== true ||
      scoreboard.artifactRevalidationValid !== true ||
      scoreboard.separatedInTime !== true
    )
      fail(
        errors,
        `${label}: candidate state requires same schema/image, valid artifact revalidation and temporal separation`,
      );
  }
  for (const field of ["reviewerHomologated", "productWideReady", "rev003Homologated"])
    if (scoreboard[field] !== false)
      fail(errors, `${label}.${field}: must remain false in this contract`);
}

export function validateRev003TemporalAssuranceContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.contractKind !== "rev003-temporal-assurance-contract")
    fail(errors, "contractKind must be rev003-temporal-assurance-contract");
  if (document?.status !== "implementation_initial_no_temporal_evidence")
    fail(errors, "status must remain implementation_initial_no_temporal_evidence");
  if (!document?.scope?.includes("no READY"))
    fail(errors, "scope must explicitly reject READY/homologation inflation");
  validateRev003LinuxX64OwnerScope(document?.platformScope, errors);
  if (
    document?.observationContract?.classifications?.join(",") !==
    "proof_pass,proof_failed,infrastructure_inconclusive"
  )
    fail(errors, "observation classifications must remain tripartite");
  if (document?.scoreboardContract?.proposedConsecutivePasses !== 5)
    fail(errors, "proposed consecutive passes must be 5 pending reviewer homologation");
  if (!document?.scoreboardContract?.candidateRule?.includes("at least 20 hours"))
    fail(
      errors,
      "candidateRule must explicitly require at least 20 hours of real temporal separation",
    );
  validateTemporalObservation(
    document?.fixtures?.validObservation,
    errors,
    "fixtures.validObservation",
  );
  validateTemporalScoreboard(
    document?.fixtures?.validCandidateScoreboard,
    errors,
    "fixtures.validCandidateScoreboard",
  );
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  if (!input) {
    console.error("usage: node validate-rev003-temporal-assurance-contract.mjs CONTRACT.json");
    process.exit(2);
  }
  const result = validateRev003TemporalAssuranceContract(JSON.parse(readFileSync(input, "utf8")));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
