import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev003ConsumerConvergenceContract } from "./validate-rev003-consumer-convergence-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL(
      "../../../docs/super-reviewer/rev003-consumer-convergence-contract.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test("accepts the canonical consumer convergence contract", () => {
  expect(validateRev003ConsumerConvergenceContract(contract)).toEqual({ valid: true, errors: [] });
});

test("rejects workload-in-runtime scope inflation", () => {
  const mutated = structuredClone(contract);
  mutated.claimBoundary.excluded = "nothing";
  const result = validateRev003ConsumerConvergenceContract(mutated);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("workload-in-runtime");
});

test("rejects review-result or homologation inflation", () => {
  const mutated = structuredClone(contract);
  mutated.preparationFailurePolicy.localHeuristicsAreReviewResult = true;
  mutated.claims.consumerConvergenceHomologated = true;
  const result = validateRev003ConsumerConvergenceContract(mutated);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("localHeuristicsAreReviewResult");
  expect(result.errors.join("\n")).toContain("consumerConvergenceHomologated");
});
