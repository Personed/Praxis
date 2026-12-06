import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev013PatchContract } from "./validate-rev013-patch-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev013-patch-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev013-patch-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev013PatchContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-013 structural fixtures are valid without claiming patch application", () => {
  const result = validateRev013PatchContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
});

test("patch preparation writes only isolated copy and never original project", () => {
  const target = cloneContract();
  target.fixtures.concurrentConflictProtected.patch.writeTarget = "original_project";
  expectInvalid(target, "preparation may write only isolated copy");

  const original = cloneContract();
  original.fixtures.concurrentConflictProtected.patch.originalProjectWritten = true;
  expectInvalid(original, "originalProjectWritten: must remain false");
});

test("patch has base result findings and before after evidence", () => {
  const finding = cloneContract();
  finding.fixtures.concurrentConflictProtected.patch.findingIds = [];
  expectInvalid(finding, "must reference at least one finding");

  const evidence = cloneContract();
  evidence.fixtures.concurrentConflictProtected.patch.evidenceBeforeRefs = [];
  expectInvalid(evidence, "evidenceBeforeRefs: must be a non-empty list");

  const hash = cloneContract();
  hash.fixtures.concurrentConflictProtected.patch.validatedResultSha256 = "bad";
  expectInvalid(hash, "must be sha256 hex");
});

test("disk and buffers are rechecked immediately before application", () => {
  const disk = cloneContract();
  disk.fixtures.concurrentConflictProtected.precondition.diskComparedImmediatelyBeforeApply = false;
  expectInvalid(disk, "diskComparedImmediatelyBeforeApply: must remain true");

  const buffer = cloneContract();
  buffer.fixtures.concurrentConflictProtected.precondition.buffersComparedImmediatelyBeforeApply = false;
  expectInvalid(buffer, "buffersComparedImmediatelyBeforeApply: must remain true");
});

test("concurrent user content is never overwritten and snapshot is not restored wholesale", () => {
  const overwrite = cloneContract();
  overwrite.fixtures.concurrentConflictProtected.precondition.userContentOverwrite = true;
  expectInvalid(overwrite, "userContentOverwrite: must remain false");

  const restore = cloneContract();
  restore.fixtures.concurrentConflictProtected.precondition.snapshotRestoreUsed = true;
  expectInvalid(restore, "snapshotRestoreUsed: must remain false");
});

test("conflict is exposed instead of silent application", () => {
  const invalid = cloneContract();
  invalid.fixtures.concurrentConflictProtected.outcome.status = "applied";
  expectInvalid(invalid, "detected conflict must be exposed as conflict");
});

test("unsupported operations are rejected fail-closed", () => {
  const invalid = cloneContract();
  invalid.fixtures.integratedBytesNeedRevalidation.patch.fileOperations[0].supported = false;
  invalid.fixtures.integratedBytesNeedRevalidation.outcome.status = "applied";
  expectInvalid(invalid, "unsupported operations must be rejected fail-closed");

  const applied = cloneContract();
  applied.fixtures.integratedBytesNeedRevalidation.outcome.unsupportedOperationApplied = true;
  expectInvalid(applied, "unsupportedOperationApplied: must remain false");
});

test("journal backup and real per-file state survive crash without blind replay", () => {
  const journal = cloneContract();
  journal.fixtures.integratedBytesNeedRevalidation.journal.journalWritten = false;
  expectInvalid(journal, "journalWritten: must remain true");

  const replay = cloneContract();
  replay.fixtures.integratedBytesNeedRevalidation.journal.blindReplay = true;
  expectInvalid(replay, "blindReplay: must remain false");
});

test("bytes diverging from validated result require revalidation and never inherit pass", () => {
  const state = cloneContract();
  state.fixtures.integratedBytesNeedRevalidation.outcome.status = "applied";
  expectInvalid(state, "bytes diverging from validated result require revalidation");

  const inherit = cloneContract();
  inherit.fixtures.integratedBytesNeedRevalidation.outcome.inheritsHistoricalPass = true;
  expectInvalid(inherit, "inheritsHistoricalPass: must remain false");
});

test("test or baseline tampering is visible and never proof of fix", () => {
  const visible = cloneContract();
  visible.fixtures.integratedBytesNeedRevalidation.testIntegrity.assertionRemovalVisible = false;
  expectInvalid(visible, "assertionRemovalVisible: must remain true");

  const proof = cloneContract();
  proof.fixtures.integratedBytesNeedRevalidation.testIntegrity.countsAsProofOfFix = true;
  expectInvalid(proof, "countsAsProofOfFix: must remain false");
});

test("assessment preserves dependency composition and honest contract-only accounting", () => {
  expect(assessment).toContain("não** implementa patch generation");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain("REV-005");
  expect(assessment).toContain("REV-012");
  expect(assessment).toContain("não contam como homologação");
});
