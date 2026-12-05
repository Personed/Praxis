import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev007LedgerContract } from "./validate-rev007-ledger-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev007-ledger-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev007-ledger-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev007LedgerContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-007 structural contract fixtures are valid without claiming production execution", () => {
  const result = validateRev007LedgerContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production ledger");
  expect(Object.keys(contract.fixtures).sort()).toEqual([
    "completedWithRetry",
    "partialCoverageBlockingFinding",
    "uncertainAfterCrash",
  ]);
});

test("lifecycle requires snapshotting/collecting and rejects invalid or post-terminal transitions", () => {
  expect(contract.lifecycle.executionStates).toEqual(
    expect.arrayContaining(["queued", "snapshotting", "preparing", "running", "collecting"]),
  );
  const invalid = cloneContract();
  invalid.fixtures.completedWithRetry.lifecycleEvents.push({
    from: "completed",
    to: "running",
    at: "2026-12-05T00:11:00Z",
  });
  expectInvalid(invalid, "terminal state has no outgoing transition");

  const skippedPhase = cloneContract();
  skippedPhase.fixtures.completedWithRetry.lifecycleEvents[1] = {
    from: "snapshotting",
    to: "running",
    at: "2026-12-05T00:00:02Z",
  };
  expectInvalid(skippedPhase, "transition snapshotting->running is not allowed");
});

test("command identity cannot be reused with different arguments, cwd or session scope", () => {
  const invalid = cloneContract();
  const original = invalid.fixtures.completedWithRetry.commands[0];
  invalid.fixtures.completedWithRetry.commands.push({
    ...original,
    argumentsHash: "sha256:other-args",
    intentHash: "sha256:other-intent",
  });
  expectInvalid(invalid, "reused with different origin, arguments or scope");
});

test("cross-session command scope is rejected fail-closed", () => {
  const invalid = cloneContract();
  invalid.fixtures.completedWithRetry.commands[0].sessionScope = "session-origin-001";
  expectInvalid(invalid, "cross-session or outside child run scope");
});

test("uncertain interrupted intent cannot be replayed automatically or settled retroactively", () => {
  const replay = cloneContract();
  replay.fixtures.uncertainAfterCrash.commands[0].automaticReplayAllowed = true;
  expectInvalid(replay, "uncertain intent must not be replayed automatically");

  const settled = cloneContract();
  settled.fixtures.uncertainAfterCrash.commands[0].settledAt = "2026-12-05T01:02:00Z";
  expectInvalid(settled, "uncertain intent cannot have settlement or exit code");
});

test("zero tests and skipped-only tests never produce a passed verdict", () => {
  const zero = cloneContract();
  zero.fixtures.uncertainAfterCrash.tests = [];
  zero.fixtures.uncertainAfterCrash.reviewRun.testVerdict = "passed";
  expectInvalid(zero, "zero tests cannot produce passed verdict");

  const skippedOnly = cloneContract();
  skippedOnly.fixtures.completedWithRetry.tests[0].status = "skipped";
  skippedOnly.fixtures.completedWithRetry.reviewRun.testVerdict = "passed";
  expectInvalid(skippedOnly, "skipped-only tests cannot produce passed verdict");
});

test("infrastructure failure remains distinct from product test failure", () => {
  const invalid = cloneContract();
  invalid.fixtures.completedWithRetry.tests[0].status = "infrastructure_failed";
  invalid.fixtures.completedWithRetry.reviewRun.testVerdict = "failed";
  expectInvalid(invalid, "infrastructure failure must remain distinct from product failure");
});

test("confirmed findings require reproduction references and dimensional consistency", () => {
  const noReproduction = cloneContract();
  noReproduction.fixtures.completedWithRetry.findings[0].reproductionTestIds = [];
  expectInvalid(noReproduction, "confirmed finding requires a referenced reproduction test");

  const verdictMismatch = cloneContract();
  verdictMismatch.fixtures.completedWithRetry.reviewRun.reviewVerdict = "no_defects_confirmed";
  expectInvalid(verdictMismatch, "confirmed finding contradicts reviewVerdict");
});

test("retries preserve prior attempts with a new identity and later sequence", () => {
  const invalid = cloneContract();
  invalid.fixtures.completedWithRetry.attempts[1].attemptId =
    invalid.fixtures.completedWithRetry.attempts[0].attemptId;
  expectInvalid(invalid, "attemptId: duplicate");

  const wrongOrder = cloneContract();
  wrongOrder.fixtures.completedWithRetry.attempts[1].sequence = 1;
  expectInvalid(wrongOrder, "sequence: duplicate");
});

test("artifact references remain host-controlled and all-zero fake hashes are rejected", () => {
  const traversal = cloneContract();
  traversal.fixtures.completedWithRetry.artifacts[0].storageKey = "../outside.bin";
  expectInvalid(traversal, "storageKey: must be host-controlled and contained");

  const zeroHash = cloneContract();
  zeroHash.fixtures.completedWithRetry.artifacts[0].sha256 = "0".repeat(64);
  expectInvalid(zeroHash, "all-zero placeholder is forbidden");

  const missingEvidence = cloneContract();
  missingEvidence.fixtures.completedWithRetry.artifacts = [];
  missingEvidence.fixtures.completedWithRetry.tests[0].artifactIds = [];
  missingEvidence.fixtures.completedWithRetry.findings[0].evidenceArtifactIds = [];
  expectInvalid(missingEvidence, "complete evidence requires at least one artifact reference");
});

test("patch references and schema versions are validated structurally", () => {
  const patchMismatch = cloneContract();
  patchMismatch.fixtures.completedWithRetry.patches.push({
    schemaVersion: 1,
    patchId: "patch-001",
    runId: "run-ledger-001",
    baseSnapshotId: "source-snapshot-contract-placeholder-001",
    resultSnapshotId: "result-snapshot-contract-placeholder-001",
    status: "proposed",
    preconditionHash: "precondition-contract-placeholder-001",
    createdAt: "2026-12-05T00:09:50Z",
  });
  expectInvalid(patchMismatch, "patch references contradict patchStatus not_requested");

  const oldSchema = cloneContract();
  oldSchema.fixtures.completedWithRetry.reviewRun.schemaVersion = 0;
  expectInvalid(oldSchema, "schemaVersion: must be 1");
});

test("assessment states contract-only accounting and remaining production gaps", () => {
  expect(assessment).toContain("não** implementa o ledger de produção");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain(
    "Nenhum critério de aceite de produção da issue #927 é declarado satisfeito",
  );
  expect(assessment).toContain("crash injection entre intenção/dispatch/resultado");
  expect(assessment).toContain("AgentRunStatus");
  expect(assessment).toContain("snapshotting");
  expect(assessment).toContain("collecting");
});

test("contract does not widen existing AgentRunStatus into review lifecycle", () => {
  const shared = readFileSync(
    new URL("../src/shared/contracts-parts/contracts-part-01.ts", import.meta.url),
    "utf8",
  );
  expect(shared).toContain(
    'export type AgentRunStatus = "running" | "completed" | "failed" | "blocked" | "cancelled";',
  );
  expect(shared).not.toContain('"snapshotting"');
  expect(shared).not.toContain('"collecting"');
});
