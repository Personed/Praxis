import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev003ConsumerConvergenceProbeExecutionContract } from "./validate-rev003-consumer-convergence-probe-execution-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL(
      "../../../docs/super-reviewer/rev003-consumer-convergence-probe-execution-contract.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test("accepts the canonical consumer convergence probe execution contract", () => {
  expect(validateRev003ConsumerConvergenceProbeExecutionContract(contract)).toEqual({
    valid: true,
    errors: [],
  });
});

test("rejects internal sidecar self-call as product IPC evidence", () => {
  const mutated = structuredClone(contract);
  mutated.productIpcBoundary.internalSidecarSelfCallForbidden = false;
  const result = validateRev003ConsumerConvergenceProbeExecutionContract(mutated);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("internalSidecarSelfCallForbidden");
});

test("rejects textual or natural-wait negative controls", () => {
  const mutated = structuredClone(contract);
  mutated.negativeControls.textualArtifactsForbidden = false;
  mutated.negativeControls.preparationTimeoutRequiresInducibleStallNotNaturalWait = false;
  const result = validateRev003ConsumerConvergenceProbeExecutionContract(mutated);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("textualArtifactsForbidden");
  expect(result.errors.join("\n")).toContain(
    "preparationTimeoutRequiresInducibleStallNotNaturalWait",
  );
});

test("rejects productive CI identity, execution claims and missing production dependencies", () => {
  const mutated = structuredClone(contract);
  mutated.evidenceAndOutcome.externalCorrelation.topLevelCiIdentityForbidden = false;
  mutated.claims.consumerProbeExecuted = true;
  mutated.productionDependencies = [];
  const result = validateRev003ConsumerConvergenceProbeExecutionContract(mutated);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("topLevelCiIdentityForbidden");
  expect(result.errors.join("\n")).toContain("consumerProbeExecuted");
  expect(result.errors.join("\n")).toContain("productionDependencies");
});
