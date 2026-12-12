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

test("rejects any status other than the exact factual status", () => {
  for (const status of [
    "no_productive_runtime_consumer_no_consumer_evidence",
    "partial_provenance_persistence_implemented_no_consumer_evidence",
    "consumer_evidence_complete",
    "consumer_convergence_homologated",
    "anything_else",
  ]) {
    const mutated = structuredClone(contract);
    mutated.status = status;
    const result = validateRev003ConsumerConvergenceContract(mutated);
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain("runtime_consumer_implemented_no_consumer_evidence");
  }
});

test("rejects any runtimeProvenancePersistence other than the exact factual value", () => {
  for (const persistence of [
    "schema_only_no_productive_writes_or_reads",
    "partial_productive_implementation",
    "productive_persistence_with_consumer_evidence",
  ]) {
    const mutated = structuredClone(contract);
    mutated.implementationStatus.runtimeProvenancePersistence = persistence;
    const result = validateRev003ConsumerConvergenceContract(mutated);
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain(
      "productive_persistence_implemented_no_consumer_evidence",
    );
  }
});

test("rejects missing or watered-down implementation decision documentation", () => {
  const missing = structuredClone(contract);
  delete missing.implementationDecisions.reviewStartRequestedDefinition;
  expect(validateRev003ConsumerConvergenceContract(missing).valid).toBe(false);

  const redefined = structuredClone(contract);
  redefined.implementationDecisions.reviewStartRequestedDefinition =
    "review_start_requested means the initial user IPC admission click";
  const redefinedResult = validateRev003ConsumerConvergenceContract(redefined);
  expect(redefinedResult.valid).toBe(false);
  expect(redefinedResult.errors.join("\n")).toContain("reviewStartRequestedDefinition");

  const looseFixture = structuredClone(contract);
  looseFixture.implementationDecisions.sqlFixturePolicy = "sql fixtures may drive the whole review";
  const looseResult = validateRev003ConsumerConvergenceContract(looseFixture);
  expect(looseResult.valid).toBe(false);
  expect(looseResult.errors.join("\n")).toContain("sqlFixturePolicy");
});
