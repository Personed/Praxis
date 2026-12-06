import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev009ArtifactContract } from "./validate-rev009-artifact-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev009-artifact-store-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev009-artifact-store-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev009ArtifactContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-009 structural fixtures are valid without claiming production execution", () => {
  const result = validateRev009ArtifactContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("partial_host_store_implemented_not_homologated");
  expect(contract.scope).toContain("partial host artifact-store implementation only");
  expect(contract.fixtures.longVideoComplete.artifact.sizeBytes).toBeGreaterThan(10 * 1024 * 1024);
});

test("artifact provenance, digest and storage key are validated", () => {
  const traversal = cloneContract();
  traversal.fixtures.longVideoComplete.artifact.storageKey = "../outside.webm";
  expectInvalid(traversal, "host-controlled and contained");

  const zeroHash = cloneContract();
  zeroHash.fixtures.longVideoComplete.artifact.sha256 = "0".repeat(64);
  expectInvalid(zeroHash, "all-zero placeholder forbidden");

  const missingRun = cloneContract();
  missingRun.fixtures.longVideoComplete.artifact.runId = "";
  expectInvalid(missingRun, "artifact.runId: must be a non-empty string");
});

test("large media cannot be memory-buffered or embedded in the event store", () => {
  const memory = cloneContract();
  memory.fixtures.longVideoComplete.importSession.bufferedEntireFileInMemory = true;
  expectInvalid(memory, "full-file memory buffering is forbidden");

  const eventBlob = cloneContract();
  eventBlob.fixtures.longVideoComplete.artifact.eventStoreBlob = true;
  expectInvalid(eventBlob, "must stay out of the event store");

  const unchunked = cloneContract();
  unchunked.fixtures.longVideoComplete.importSession.chunked = false;
  expectInvalid(unchunked, "must use chunks/streams");
});

test("bytes must persist before metadata and import identity is idempotent", () => {
  const invalid = cloneContract();
  invalid.fixtures.longVideoComplete.importSession.bytesBeforeMetadataPublication = false;
  expectInvalid(invalid, "bytes must persist before metadata publication");

  const wrongKey = cloneContract();
  wrongKey.fixtures.longVideoComplete.importSession.idempotencyKey = "unrelated";
  expectInvalid(wrongKey, "must be tied to artifact identity");
});

test("failed or partial imports never publish successful complete artifacts", () => {
  const invalid = cloneContract();
  invalid.fixtures.quotaInterruptedPartial.importSession.state = "completed";
  expectInvalid(invalid, "partial or failed import cannot publish success");

  const falseComplete = cloneContract();
  falseComplete.fixtures.quotaInterruptedPartial.artifact.completeness = "complete";
  expectInvalid(falseComplete, "failed/interrupted import cannot produce complete artifact");
});

test("Range reads are scoped and complete downloads must match digest", () => {
  const cross = cloneContract();
  cross.fixtures.longVideoComplete.readAccess.sessionScope = "session-other";
  expectInvalid(cross, "cross-scope read");

  const digest = cloneContract();
  digest.fixtures.longVideoComplete.readAccess.downloadDigestMatches = false;
  expectInvalid(digest, "complete artifact download must match digest");

  const range = cloneContract();
  range.fixtures.longVideoComplete.readAccess.rangeEnd =
    range.fixtures.longVideoComplete.artifact.sizeBytes;
  expectInvalid(range, "range exceeds artifact size");
});

test("viewer stays separate and media is not automatically sent to the model", () => {
  const viewer = cloneContract();
  viewer.fixtures.longVideoComplete.readAccess.viewerSeparatedFromPrivilegedBridge = false;
  expectInvalid(viewer, "viewer must remain separated");

  const model = cloneContract();
  model.fixtures.longVideoComplete.artifact.autoSentToModel = true;
  expectInvalid(model, "must not automatically send media");
});

test("retention preserves originals and derived media cannot replace them", () => {
  const original = cloneContract();
  original.fixtures.longVideoComplete.artifact.retention.originalPreserved = false;
  expectInvalid(original, "original evidence must be preserved");

  const derived = cloneContract();
  derived.fixtures.longVideoComplete.artifact.derivation = { kind: "transcode", codec: "mp4" };
  expectInvalid(derived, "derived media must reference originalArtifactId");
});

test("composition with REV-003 and REV-007 cannot be silently removed", () => {
  const invalid = cloneContract();
  invalid.composition.rev003 = [];
  expectInvalid(invalid, "must preserve realpath containment");

  const noRun = cloneContract();
  noRun.composition.rev007 = [];
  expectInvalid(noRun, "must preserve run provenance");
});

test("assessment separates original contract accounting from partial implementation", () => {
  expect(assessment).toContain("não** implementava ArtifactStore");
  expect(assessment).toContain("implementação parcial do contrato");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain("REV-009 compõe essas invariantes");
  expect(assessment).toContain("não redefine prova de mídia");
  expect(assessment).toContain("AC-07 vídeo >10 MiB");
  expect(assessment).toContain("não é prova real");
});
