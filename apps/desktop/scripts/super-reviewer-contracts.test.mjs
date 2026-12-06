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
  expect(contract.contractVersion).toBe(1);
  const covered = new Set();
  for (const [name, fixture] of Object.entries(contract.fixtures)) {
    for (const [fixtureKey, entityName] of Object.entries(entityKeys)) {
      const entity = fixture[fixtureKey];
      const schema = contract.entities[entityName];
      if ((fixtureKey === "finding" || fixtureKey === "artifact") && entity === null) continue;
      expect(entity, `${name}.${fixtureKey}`).toBeTruthy();
      covered.add(entityName);
      expect(entity.schemaVersion, `${name}.${fixtureKey}.schemaVersion`).toBe(1);
      for (const field of schema.required) {
        expect(entity, `${name}.${fixtureKey}.${field}`).toHaveProperty(field);
      }
      for (const [field, values] of Object.entries(schema.enums)) {
        expect(values, `${name}.${fixtureKey}.${field}`).toContain(entity[field]);
      }
    }
  }
  expect(covered).toEqual(new Set(Object.values(entityKeys)));
});

test("context, transport, tests and artifacts resolve to the same review and snapshot", () => {
  for (const fixture of Object.values(contract.fixtures)) {
    const { reviewRun, contextBundle, environment, testResult, finding, artifact } = fixture;
    expect(contextBundle).toMatchObject({
      runId: reviewRun.runId,
      originSessionId: reviewRun.originSessionId,
      originAgentRunId: reviewRun.originAgentRunId,
      originMessageId: reviewRun.originMessageId,
      contextSnapshotId: reviewRun.contextSnapshotId,
    });
    for (const entity of [contextBundle, testResult, finding, artifact].filter(Boolean)) {
      expect(entity.runId).toBe(reviewRun.runId);
      expect(entity.sourceSnapshotId).toBe(reviewRun.sourceSnapshotId);
    }
    expect(environment).toMatchObject({
      runId: reviewRun.runId,
      profileId: reviewRun.environmentProfileId,
      transport: {
        protocolVersion: 1,
        authentication: "host-issued-run-scoped-credential",
        scope: reviewRun.runId,
      },
      lease: { owner: contract.canonicalOwner, resumableWithinRun: true },
    });
    expect(reviewRun.childSessionId).not.toBe(reviewRun.originSessionId);
    expect(testResult.artifactIds).toEqual(artifact ? [artifact.artifactId] : []);
    if (artifact) {
      expect(artifact.testId).toBe(testResult.testId);
      expect(artifact.attemptId).toBe(testResult.attemptId);
    }
    if (finding?.confidence === "confirmed") {
      expect(finding.reproductionTestIds).toEqual([testResult.testId]);
      expect(finding.evidenceArtifactIds).toEqual(testResult.artifactIds);
      expect(testResult.status).toBe("failed");
    }
  }
});

test("contract separates hypotheses, infrastructure, cancellation and incomplete evidence", () => {
  expect(contract.fixtures.hypothesis.finding.confidence).toBe("hypothesis");
  expect(contract.fixtures.hypothesis.reviewRun.reviewVerdict).toBe("hypotheses_only");
  expect(contract.fixtures.hypothesis.finding.reproductionTestIds).toEqual([]);
  expect(contract.fixtures.infrastructure_blocked.testResult.status).toBe("infrastructure_failed");
  expect(contract.fixtures.infrastructure_blocked.reviewRun.reviewVerdict).toBe("inconclusive");
  expect(contract.fixtures.infrastructure_blocked.finding).toBeNull();
  expect(contract.fixtures.infrastructure_blocked.artifact).toBeNull();
  expect(contract.fixtures.cancelled.reviewRun.executionStatus).toBe("cancelled");
  expect(contract.fixtures.cancelled.environment.state).toBe("stopping");
  expect(contract.fixtures.incomplete_evidence.reviewRun).toMatchObject({
    executionStatus: "completed",
    evidenceStatus: "incomplete",
    reviewVerdict: "defects_confirmed",
    coverageStatus: "partial",
  });
  const resumed = contract.fixtures.resume_same_review;
  expect(resumed.reviewRun.resumption).toMatchObject({
    sameReviewRun: true,
    journalCursor: expect.stringMatching(/\S/),
    resumedAttemptId: resumed.testResult.attemptId,
  });
});

test("contract does not introduce provider, model or effort fallback ownership", () => {
  for (const { reviewRun } of Object.values(contract.fixtures)) {
    expect(reviewRun.mode).toBe("review");
    expect(reviewRun.patchStatus).toBe("not_requested");
    expect(reviewRun.modelSelection).toEqual({
      providerId: expect.stringMatching(/\S/),
      modelId: expect.stringMatching(/\S/),
      effortId: expect.stringMatching(/\S/),
      source: "origin-session-user-selection",
      fallback: "forbidden",
    });
  }
});

test("contract stays consistent with backlog, ADR and inventory", () => {
  const backlog = JSON.parse(
    readFileSync(new URL("../../../docs/super-reviewer/backlog.json", import.meta.url), "utf8"),
  );
  const rev001 = backlog.issues?.find((item) => item.id === "REV-001");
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
  const matrix = JSON.parse(
    readFileSync(
      new URL("../../../docs/super-reviewer/kiri-compatibility-matrix.json", import.meta.url),
      "utf8",
    ),
  );
  expect(matrix.personaSourceRevision).toBe(backlog.sources.persona);
  expect(inventory).toContain(backlog.sources.persona);
  expect(adr).toContain(backlog.sources.persona);
  expect(inventory).toContain("MIT");
  for (const issueNumber of rev001.existingIssues) {
    expect(adr).toContain(`https://github.com/Personed/Praxis/issues/${issueNumber}`);
  }
});

test("the spec, backlog and acceptance matrix keep the same gates and dependencies", () => {
  const readDoc = (path) => readFileSync(new URL(`../../../docs/${path}`, import.meta.url), "utf8");
  const backlog = JSON.parse(readDoc("super-reviewer/backlog.json"));
  const acceptance = readDoc("super-reviewer/acceptance.md");
  const plan = readDoc("superpowers/plans/2026-12-05-super-agente-revisor-kiri.md");
  const spec = readDoc("superpowers/specs/2026-12-05-super-agente-revisor-kiri-design.md");
  const ledger = JSON.parse(readDoc("super-reviewer/rev007-ledger-contract.json"));
  expect(new Set(contract.entities.ReviewRun.enums.executionStatus)).toEqual(
    new Set(ledger.lifecycle.executionStates),
  );

  const knownIds = new Set(backlog.issues.map((issue) => issue.id));
  for (const issue of backlog.issues) {
    expect(plan).toContain(`[${issue.id}](${issue.issueUrl})`);
    for (const dependence of issue.dependsOn) expect(knownIds.has(dependence)).toBe(true);
    for (const criterion of issue.acceptanceIds) expect(acceptance).toContain(`| ${criterion} |`);
  }
  for (const gate of ["PV", "RC-R", "RC-C"]) {
    expect(spec).toContain(gate);
    expect(acceptance).toContain(gate);
  }
});
