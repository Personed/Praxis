import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev012DeliveryContract } from "./validate-rev012-delivery-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev012-delivery-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev012-delivery-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev012DeliveryContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-012 structural fixtures are valid without claiming production execution", () => {
  const result = validateRev012DeliveryContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
  expect(Object.keys(contract.fixtures).sort()).toEqual([
    "reconnectedOriginalSession",
    "removedSessionUncertainResult",
  ]);
});

test("result and outbox persist before visual notification and target original session", () => {
  const late = cloneContract();
  late.fixtures.reconnectedOriginalSession.outbox.persistedBeforeVisualNotification = false;
  expectInvalid(late, "must persist before visual notification");

  const redirected = cloneContract();
  redirected.fixtures.reconnectedOriginalSession.outbox.targetSessionId = "session-active-other";
  expectInvalid(redirected, "delivery must target the original session");

  const early = cloneContract();
  early.fixtures.reconnectedOriginalSession.outbox.createdAt = "2026-12-05T05:59:00Z";
  expectInvalid(early, "cannot precede result persistence");
});

test("same idempotency key with divergent payload is rejected", () => {
  const invalid = cloneContract();
  invalid.fixtures.reconnectedOriginalSession.publicationAttempts[1].payloadHash =
    "different-payload";
  expectInvalid(invalid, "same idempotency key with divergent payload");
});

test("projection remains idempotent, scoped and never creates hidden model turns", () => {
  const hidden = cloneContract();
  hidden.fixtures.reconnectedOriginalSession.projection.createsHiddenModelTurn = true;
  expectInvalid(hidden, "hidden model turn is forbidden");

  const wrongSession = cloneContract();
  wrongSession.fixtures.reconnectedOriginalSession.projection.targetSessionId = "session-other";
  expectInvalid(wrongSession, "projection must stay in original session");

  const nonIdempotent = cloneContract();
  nonIdempotent.fixtures.reconnectedOriginalSession.projection.idempotent = false;
  expectInvalid(nonIdempotent, "delivery must be idempotent");
});

test("published result remains available through wait and unpublished result is not rendered", () => {
  const noWait = cloneContract();
  noWait.fixtures.reconnectedOriginalSession.projection.waitResultDelivered = false;
  expectInvalid(noWait, "published result must remain available through wait");

  const earlyRender = cloneContract();
  earlyRender.fixtures.removedSessionUncertainResult.projection.rendererNotificationSent = true;
  expectInvalid(earlyRender, "renderer notification before publication");
});

test("partial or unavailable media is never announced as available", () => {
  const invalid = cloneContract();
  invalid.fixtures.removedSessionUncertainResult.result.artifactRefs[0].announcedAsAvailable = true;
  expectInvalid(invalid, "unavailable media cannot be announced");

  const partial = cloneContract();
  partial.fixtures.reconnectedOriginalSession.result.artifactRefs[0].completeness = "partial";
  expectInvalid(partial, "partial media cannot be announced as available");
});

test("restart reconciliation never replays uncertainty and new execution uses new IDs", () => {
  const replay = cloneContract();
  replay.fixtures.removedSessionUncertainResult.reconciliation.automaticReplayAllowed = true;
  expectInvalid(replay, "automatic replay is forbidden");

  const sameIds = cloneContract();
  sameIds.fixtures.reconnectedOriginalSession.reconciliation.newExecutionUsesNewIds = false;
  expectInvalid(sameIds, "new execution must use new IDs");

  const provenance = cloneContract();
  provenance.fixtures.reconnectedOriginalSession.reconciliation.attemptId = "attempt-other";
  expectInvalid(provenance, "reconciliation.attemptId: does not match result");
});

test("archived or removed sessions retain tombstones and never redirect", () => {
  const noTombstone = cloneContract();
  noTombstone.fixtures.removedSessionUncertainResult.sessionDisposition.tombstoneRetained = false;
  expectInvalid(noTombstone, "archived/removed session requires tombstone retention");

  const redirect = cloneContract();
  redirect.fixtures.reconnectedOriginalSession.sessionDisposition.redirectToActiveConversation = true;
  expectInvalid(redirect, "redirect to active conversation is forbidden");
});

test("restart recovery does not claim background reasoning while app was closed", () => {
  const invalid = cloneContract();
  invalid.fixtures.reconnectedOriginalSession.restartRecoveryClaim =
    "continues_reasoning_while_closed";
  expectInvalid(invalid, "must not claim background reasoning");
});

test("composition with REV-007 uncertain results and REV-009 durable media is binding", () => {
  const noRev007 = cloneContract();
  noRev007.composition.rev007 = [];
  expectInvalid(noRev007, "must preserve uncertain-result discipline");

  const noRev009 = cloneContract();
  noRev009.composition.rev009 = [];
  expectInvalid(noRev009, "must preserve durable-media discipline");
});

test("assessment scopes contract fixtures, SQLite implementation, and recovery boundaries", () => {
  expect(assessment).toContain("`contract_only_not_implemented` se refere aos exemplos no JSON");
  expect(assessment).toContain("A implementação SQLite acima tem testes próprios");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("nunca migram para a conversa ativa");
  expect(assessment).toContain("não cria turno oculto");
  expect(assessment).toContain("não significa continuar raciocínio");
  expect(assessment).toContain("Crash injection/replay/payload divergente/concorrência");
});
