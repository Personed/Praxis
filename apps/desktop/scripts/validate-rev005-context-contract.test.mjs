import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev005ContextContract } from "./validate-rev005-context-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev005-context-snapshot-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev005-context-snapshot-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev005ContextContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-005 structural fixtures are valid without claiming production execution", () => {
  const result = validateRev005ContextContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
  expect(Object.keys(contract.fixtures).sort()).toEqual([
    "gitDirtyReliableBuffer",
    "nonGitEditorUnavailable",
  ]);
});

test("source identity comes from materialized content and never aliases HEAD", () => {
  const invalid = cloneContract();
  const snapshot = invalid.fixtures.gitDirtyReliableBuffer.sourceSnapshot;
  snapshot.sourceSnapshotId = snapshot.headSha;
  expectInvalid(invalid, "HEAD SHA must not be source content identity");

  const wrongDerivation = cloneContract();
  wrongDerivation.fixtures.gitDirtyReliableBuffer.sourceSnapshot.identityDerivedFrom = "head_sha";
  expectInvalid(wrongDerivation, "identityDerivedFrom: invalid value");
});

test("summary never replaces integral paginated history through the fixed cursor", () => {
  const invalid = cloneContract();
  invalid.fixtures.gitDirtyReliableBuffer.contextBundle.integralHistoryAuthoritative = false;
  expectInvalid(invalid, "summary must not replace integral history");

  const gap = cloneContract();
  gap.fixtures.gitDirtyReliableBuffer.historyPages[1].startCursor = 22;
  expectInvalid(gap, "cursor sequence is not contiguous");

  const duplicate = cloneContract();
  duplicate.fixtures.gitDirtyReliableBuffer.historyPages[1].eventIds.push("event-001");
  expectInvalid(duplicate, "duplicate event-001");
});

test("manifest paths are contained and file identity placeholders stay explicit", () => {
  const traversal = cloneContract();
  traversal.fixtures.gitDirtyReliableBuffer.manifestEntries[0].path = "../outside.ts";
  expectInvalid(traversal, "must be relative and contained");

  const zeroHash = cloneContract();
  zeroHash.fixtures.gitDirtyReliableBuffer.manifestEntries[0].sha256 = "0".repeat(64);
  expectInvalid(zeroHash, "all-zero placeholder forbidden");

  const duplicatePath = cloneContract();
  duplicatePath.fixtures.gitDirtyReliableBuffer.manifestEntries[1].path = "src/app.ts";
  expectInvalid(duplicatePath, "path: duplicate");
});

test("unreliable editor buffers cannot be claimed as captured overlays", () => {
  const invalid = cloneContract();
  const overlay = invalid.fixtures.gitDirtyReliableBuffer.editorOverlay;
  overlay.reliableRevision = false;
  expectInvalid(invalid, "overlay requires reliable content and revision");

  const writesOriginal = cloneContract();
  writesOriginal.fixtures.gitDirtyReliableBuffer.editorOverlay.buffers[0].originalWriteAllowed = true;
  expectInvalid(writesOriginal, "writing the original buffer/file is forbidden");
});

test("unavailable editor capture requires disk fallback and explicit omission", () => {
  const invalid = cloneContract();
  invalid.fixtures.nonGitEditorUnavailable.contextBundle.omissions = [];
  invalid.fixtures.nonGitEditorUnavailable.unavailabilities =
    invalid.fixtures.nonGitEditorUnavailable.unavailabilities.filter(
      (item) => item.kind !== "editor_buffer",
    );
  expectInvalid(invalid, "unavailable editor capture requires explicit omission/unavailability");

  const noFallback = cloneContract();
  noFallback.fixtures.nonGitEditorUnavailable.editorOverlay.diskFallbackDeclared = false;
  expectInvalid(noFallback, "must declare disk version");
});

test("materialization rejects writable original mounts and path or symlink escapes", () => {
  const invalid = cloneContract();
  invalid.fixtures.gitDirtyReliableBuffer.sourceSnapshot.materialization.writableBindMountOfOriginal = true;
  expectInvalid(invalid, "writable bind mount of original is forbidden");

  const escapeMutation = cloneContract();
  escapeMutation.fixtures.gitDirtyReliableBuffer.sourceSnapshot.materialization.symlinkEscapeCount = 1;
  expectInvalid(escapeMutation, "path or symlink escapes detected");
});

test("mutation during capture cannot produce an accepted snapshot", () => {
  const invalid = cloneContract();
  invalid.fixtures.gitDirtyReliableBuffer.sourceSnapshot.mutationDuringCapture =
    "detected_invalidated";
  expectInvalid(invalid, "invalidated capture cannot be accepted");
});

test("secrets and cross-session context access are denied fail-closed", () => {
  const secret = cloneContract();
  secret.fixtures.gitDirtyReliableBuffer.secretBoundary.modelContextContainsSecrets = true;
  expectInvalid(secret, "secrets must stay outside model context");

  const cross = cloneContract();
  cross.fixtures.gitDirtyReliableBuffer.secretBoundary.crossSessionAccess = "allowed";
  expectInvalid(cross, "cross-session access must be denied");
});

test("baseline absence requires an explicit reason", () => {
  const invalid = cloneContract();
  delete invalid.fixtures.nonGitEditorUnavailable.sourceSnapshot.baseline.reason;
  expectInvalid(invalid, "unavailable baseline requires explicit reason");
});

test("assessment states contract-only accounting and REV-007 provenance integration", () => {
  expect(assessment).toContain("não** implementa exportador de snapshot");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain(
    "`sourceSnapshotId` identifica o conteúdo efetivamente materializado",
  );
  expect(assessment).toContain("Contrato REV-007");
  expect(assessment).toContain("não reinventa");
  expect(assessment).toContain("Fixtures reais Git/não Git");
});
