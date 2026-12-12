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

test("rejects any status other than the exact corrected factual status", () => {
  for (const status of [
    "partial_provenance_persistence_implemented_no_consumer_evidence",
    "consumer_evidence_complete",
    "anything_else",
  ]) {
    const mutated = structuredClone(contract);
    mutated.status = status;
    const result = validateRev003ConsumerConvergenceContract(mutated);
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain(
      "no_productive_runtime_consumer_no_consumer_evidence",
    );
  }
});

test("rejects any runtimeProvenancePersistence other than schema-only", () => {
  const mutated = structuredClone(contract);
  mutated.implementationStatus.runtimeProvenancePersistence = "partial_productive_implementation";
  const result = validateRev003ConsumerConvergenceContract(mutated);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("schema_only_no_productive_writes_or_reads");
});
