import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev003TemporalAssuranceContract } from "./validate-rev003-temporal-assurance-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL(
      "../../../docs/super-reviewer/rev003-temporal-assurance-contract.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

function invalid(mutate, message) {
  const document = structuredClone(contract);
  mutate(document);
  const result = validateRev003TemporalAssuranceContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(message);
}

test("temporal assurance contract fixture is structurally valid without homologation", () => {
  const result = validateRev003TemporalAssuranceContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.fixtures.validCandidateScoreboard.rev003Homologated).toBe(false);
});

test("proof pass requires independently valid artifacts", () => {
  invalid((document) => {
    document.fixtures.validObservation.validatorResult = "failed";
  }, "proof_pass requires valid independent validation");
});

test("temporal observations require real time ordering and exact revision identity", () => {
  invalid((document) => {
    document.fixtures.validObservation.finishedAtUtc =
      document.fixtures.validObservation.startedAtUtc;
  }, "must be after startedAtUtc");
  invalid((document) => {
    document.fixtures.validObservation.commitSha = "main";
  }, "commitSha");
});

test("duplicate workflow runs cannot count as temporal evidence", () => {
  invalid((document) => {
    document.fixtures.validCandidateScoreboard.distinctWorkflowRunIds[4] = 5001;
  }, "duplicate workflow runs");
});

test("candidate scoreboard requires five consecutive validated passes and same proof identity", () => {
  invalid((document) => {
    document.fixtures.validCandidateScoreboard.consecutiveProofPasses = 4;
  }, "at least 5 consecutive");
  invalid((document) => {
    document.fixtures.validCandidateScoreboard.artifactRevalidationValid = false;
  }, "valid artifact revalidation");
});

test("candidate rule explicitly requires the twenty-hour real separation threshold", () => {
  invalid((document) => {
    document.scoreboardContract.candidateRule =
      "five consecutive proof_pass observations in distinct scheduled workflow runs separated in time";
  }, "at least 20 hours");
});

test("candidate scoreboard remains non-homologated and never product-ready", () => {
  invalid((document) => {
    document.fixtures.validCandidateScoreboard.reviewerHomologated = true;
  }, "reviewerHomologated");
  invalid((document) => {
    document.fixtures.validCandidateScoreboard.productWideReady = true;
  }, "productWideReady");
});
