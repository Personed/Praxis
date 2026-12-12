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

const HOMOLOGATED_TEMPORAL_STATUS = "linux_x64_temporal_stability_homologated_scoped";
const HOMOLOGATED_WORKFLOW_RUN_IDS = [
  47669035926, 47903672201, 48133023096, 48406737542, 48667700289, 48899707465,
];
const HOMOLOGATED_GAPS_HOURS = [28.0, 22.8, 26.6, 25.7, 24.7];
const HOMOLOGATED_NON_CLAIMS = [
  "not_rev003_homologation",
  "not_product_wide_ready",
  "does_not_cover_hidden_view",
  "does_not_cover_consumer_convergence",
  "does_not_cover_multiplatform",
];

function validateLinuxX64TemporalHomologation(homologation, errors) {
  const label = "linuxX64TemporalHomologation";
  if (!homologation || typeof homologation !== "object" || Array.isArray(homologation)) {
    fail(errors, `${label}: object required`);
    return;
  }
  if (homologation.status !== "homologated_scoped_subcriterion")
    fail(errors, `${label}.status: exact scoped-subcriterion status required`);
  if (homologation.homologatedOn !== "2026-12-12")
    fail(errors, `${label}.homologatedOn: exact homologation date required`);
  if (homologation.homologatedBy !== "backend_coordination_after_independent_audit")
    fail(errors, `${label}.homologatedBy: exact decision provenance required`);
  if (homologation.consecutiveProofPasses !== 6)
    fail(errors, `${label}.consecutiveProofPasses: exactly 6 audited passes required`);
  if (homologation.workflowRunIds?.join(",") !== HOMOLOGATED_WORKFLOW_RUN_IDS.join(","))
    fail(errors, `${label}.workflowRunIds: exact audited run list required`);
  if (homologation.scoreboardWorkflowRunId !== 48899707465)
    fail(errors, `${label}.scoreboardWorkflowRunId: exact audited scoreboard run required`);
  if (homologation.scoreboardArtifactId !== 16581434257)
    fail(errors, `${label}.scoreboardArtifactId: exact audited scoreboard artifact required`);
  if (homologation.finishedAtUtcGapsHours?.join(",") !== HOMOLOGATED_GAPS_HOURS.join(","))
    fail(errors, `${label}.finishedAtUtcGapsHours: exact audited temporal gaps required`);
  if (homologation.proofSchema !== "rev003-runtime-manager-productive-v1")
    fail(errors, `${label}.proofSchema: exact productive proof schema required`);
  if (
    homologation.imageDigest !==
    "sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773"
  )
    fail(errors, `${label}.imageDigest: exact pinned digest required`);
  if (homologation.kiriVersion !== "0.3.0")
    fail(errors, `${label}.kiriVersion: exact audited Kiri version required`);
  if (homologation.artifactRevalidationValid !== true)
    fail(errors, `${label}.artifactRevalidationValid: independent revalidation is required`);
  if (homologation.infrastructureInconclusiveCountedAsPass !== false)
    fail(errors, `${label}.infrastructureInconclusiveCountedAsPass: must remain false`);
  if (!homologation.digestCaveat?.includes("declarative workflow pinning"))
    fail(errors, `${label}.digestCaveat: declarative-pinning caveat required`);
  if (homologation.explicitNonClaims?.join(",") !== HOMOLOGATED_NON_CLAIMS.join(","))
    fail(errors, `${label}.explicitNonClaims: exact anti-inflation boundaries required`);
}

export function validateRev003TemporalAssuranceContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.contractKind !== "rev003-temporal-assurance-contract")
    fail(errors, "contractKind must be rev003-temporal-assurance-contract");
  if (document?.status !== HOMOLOGATED_TEMPORAL_STATUS)
    fail(errors, `status must be ${HOMOLOGATED_TEMPORAL_STATUS}`);
  validateLinuxX64TemporalHomologation(document?.linuxX64TemporalHomologation, errors);
  if (!document?.scope?.includes("no READY"))
    fail(errors, "scope must explicitly reject READY/homologation inflation");
  validateRev003LinuxX64OwnerScope(document?.platformScope, errors);
  if (
    document?.observationContract?.classifications?.join(",") !==
    "proof_pass,proof_failed,infrastructure_inconclusive"
  )
    fail(errors, "observation classifications must remain tripartite");
  if (document?.scoreboardContract?.proposedConsecutivePasses !== 5)
    fail(errors, "proposed consecutive passes must remain the contracted threshold of 5");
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
