import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/contracts/review-contracts.json", import.meta.url),
    "utf8",
  ),
);
const entityKeys = {
  reviewRun: "ReviewRun",
  contextBundle: "ReviewContextBundle",
  environment: "ReviewEnvironment",
  finding: "ReviewFinding",
  testResult: "TestResult",
  artifact: "Artifact",
};

test("REV-001 fixtures cover the required review outcomes", () => {
  expect(Object.keys(contract.fixtures).sort()).toEqual([
    "cancelled",
    "hypothesis",
    "incomplete_evidence",
    "infrastructure_blocked",
    "resume_same_review",
    "success",
  ]);
});

test("every fixture satisfies required fields and enum values", () => {
  for (const [name, fixture] of Object.entries(contract.fixtures)) {
    for (const [fixtureKey, entityName] of Object.entries(entityKeys)) {
      const entity = fixture[fixtureKey];
      const schema = contract.entities[entityName];
      expect(entity, `${name}.${fixtureKey}`).toBeTruthy();
      for (const field of schema.required) {
        expect(entity, `${name}.${fixtureKey}.${field}`).toHaveProperty(field);
      }
      for (const [field, values] of Object.entries(schema.enums)) {
        expect(values, `${name}.${fixtureKey}.${field}`).toContain(entity[field]);
      }
    }
    expect(fixture.reviewRun.runId).toBe(fixture.environment.runId);
    expect(fixture.finding.runId).toBe(fixture.reviewRun.runId);
    expect(fixture.testResult.runId).toBe(fixture.reviewRun.runId);
    expect(fixture.artifact.runId).toBe(fixture.reviewRun.runId);
  }
});

test("contract separates hypotheses, infrastructure, cancellation and incomplete evidence", () => {
  expect(contract.fixtures.hypothesis.finding.confidence).toBe("hypothesis");
  expect(contract.fixtures.hypothesis.reviewRun.reviewVerdict).toBe("hypotheses_only");
  expect(contract.fixtures.infrastructure_blocked.testResult.status).toBe("infrastructure_failed");
  expect(contract.fixtures.infrastructure_blocked.reviewRun.reviewVerdict).toBe("inconclusive");
  expect(contract.fixtures.cancelled.reviewRun.executionStatus).toBe("cancelled");
  expect(contract.fixtures.incomplete_evidence.reviewRun.evidenceStatus).toBe("incomplete");
  expect(contract.fixtures.resume_same_review.reviewRun.resumption.sameReviewRun).toBe(true);
});

test("contract does not introduce provider, model or effort fallback ownership", () => {
  const serialized = JSON.stringify(contract);
  expect(serialized).not.toContain("fallbackModel");
  expect(serialized).not.toContain("fallbackProvider");
  expect(serialized).not.toContain("fallbackEffort");
});

test("contract stays consistent with backlog, ADR and inventory", () => {
  const backlog = JSON.parse(
    readFileSync(new URL("../../../docs/super-reviewer/backlog.json", import.meta.url), "utf8"),
  );
  const rev001 =
    backlog.issues?.find((item) => item.id === "REV-001");
  const serializedBacklog = JSON.stringify(backlog);
  for (const entity of Object.values(entityKeys)) {
    expect(serializedBacklog).toContain(entity);
  }
  expect(rev001).toBeTruthy();
  const adr = readFileSync(
    new URL("../../../docs/architecture/super-reviewer-persona-adr.md", import.meta.url),
    "utf8",
  );
  expect(adr).toContain("persona-inventory.md");
  expect(adr).toContain("review-contracts.md");
  const inventory = readFileSync(
    new URL("../../../docs/super-reviewer/persona-inventory.md", import.meta.url),
    "utf8",
  );
  expect(inventory).toContain("f0753e8b152ba6ea91cf12246134c0b7df171574");
  expect(inventory).toContain("MIT");
});
