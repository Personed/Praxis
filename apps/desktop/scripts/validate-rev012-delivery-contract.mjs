#!/usr/bin/env node

import { readFileSync } from "node:fs";

function fail(errors, message) {
  errors.push(message);
}

function requireFields(errors, label, value, fields) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(errors, `${label}: object missing`);
    return false;
  }
  for (const field of fields) if (!(field in value)) fail(errors, `${label}.${field}: missing`);
  if (fields.includes("schemaVersion") && value.schemaVersion !== 1)
    fail(errors, `${label}.schemaVersion: must be 1`);
  return true;
}

function requireEnum(errors, label, value, allowed) {
  if (!allowed.includes(value)) fail(errors, `${label}: invalid value ${JSON.stringify(value)}`);
}

function nonEmpty(errors, label, value) {
  if (typeof value !== "string" || value.length === 0)
    fail(errors, `${label}: must be a non-empty string`);
}

function validateResult(errors, name, fixture, contract) {
  const entity = contract.entities.reviewResult;
  const result = fixture.result;
  if (!requireFields(errors, `${name}.result`, result, entity.required)) return null;
  for (const field of [
    "resultId",
    "runId",
    "attemptId",
    "originSessionId",
    "originAgentRunId",
    "originMessageId",
  ])
    nonEmpty(errors, `${name}.result.${field}`, result[field]);
  if (!Array.isArray(result.artifactRefs))
    fail(errors, `${name}.result.artifactRefs: must be an array`);
  for (const [index, artifact] of (result.artifactRefs ?? []).entries()) {
    const label = `${name}.result.artifactRefs[${index}]`;
    nonEmpty(errors, `${label}.artifactId`, artifact.artifactId);
    if (artifact.announcedAsAvailable === true && artifact.durablyImported !== true)
      fail(errors, `${label}: unavailable media cannot be announced`);
    if (artifact.announcedAsAvailable === true && artifact.completeness !== "complete")
      fail(errors, `${label}: partial media cannot be announced as available`);
  }
  return result;
}

function validateOutbox(errors, name, fixture, contract, result) {
  const entity = contract.entities.deliveryOutbox;
  const outbox = fixture.outbox;
  if (!requireFields(errors, `${name}.outbox`, outbox, entity.required)) return null;
  requireEnum(errors, `${name}.outbox.state`, outbox.state, entity.states);
  if (!result) return outbox;
  if (outbox.resultId !== result.resultId)
    fail(errors, `${name}.outbox.resultId: does not match result`);
  if (outbox.targetSessionId !== result.originSessionId)
    fail(errors, `${name}.outbox.targetSessionId: delivery must target the original session`);
  if (!outbox.idempotencyKey?.includes(result.resultId))
    fail(errors, `${name}.outbox.idempotencyKey: must be tied to result identity`);
  nonEmpty(errors, `${name}.outbox.payloadHash`, outbox.payloadHash);
  if (outbox.persistedBeforeVisualNotification !== true)
    fail(errors, `${name}.outbox: result/intent must persist before visual notification`);
  if (Date.parse(outbox.createdAt) < Date.parse(result.persistedAt))
    fail(errors, `${name}.outbox.createdAt: cannot precede result persistence`);
  return outbox;
}

function validatePublicationAttempts(errors, name, fixture, outbox) {
  const attempts = Array.isArray(fixture.publicationAttempts) ? fixture.publicationAttempts : [];
  const payloads = new Map();
  for (const [index, attempt] of attempts.entries()) {
    const label = `${name}.publicationAttempts[${index}]`;
    nonEmpty(errors, `${label}.idempotencyKey`, attempt.idempotencyKey);
    nonEmpty(errors, `${label}.payloadHash`, attempt.payloadHash);
    if (
      payloads.has(attempt.idempotencyKey) &&
      payloads.get(attempt.idempotencyKey) !== attempt.payloadHash
    )
      fail(errors, `${label}: same idempotency key with divergent payload`);
    payloads.set(attempt.idempotencyKey, attempt.payloadHash);
  }
  if (outbox && attempts.length > 0 && !payloads.has(outbox.idempotencyKey))
    fail(errors, `${name}.publicationAttempts: outbox idempotency key missing`);
}

function validateProjection(errors, name, fixture, contract, result, outbox) {
  const entity = contract.entities.deliveryProjection;
  const projection = fixture.projection;
  if (!requireFields(errors, `${name}.projection`, projection, entity.required)) return;
  if (outbox && projection.outboxId !== outbox.outboxId)
    fail(errors, `${name}.projection.outboxId: does not match outbox`);
  if (result && projection.targetSessionId !== result.originSessionId)
    fail(errors, `${name}.projection.targetSessionId: projection must stay in original session`);
  if (!Number.isSafeInteger(projection.eventCursor) || projection.eventCursor < 1)
    fail(errors, `${name}.projection.eventCursor: must be a positive integer`);
  if (projection.idempotent !== true)
    fail(errors, `${name}.projection: delivery must be idempotent`);
  if (projection.createsHiddenModelTurn !== false)
    fail(errors, `${name}.projection: hidden model turn is forbidden`);
  if (outbox?.state === "published" && projection.waitResultDelivered !== true)
    fail(errors, `${name}.projection: published result must remain available through wait`);
  if (outbox?.state !== "published" && projection.rendererNotificationSent === true)
    fail(errors, `${name}.projection: renderer notification before publication`);
}

function validateReconciliation(errors, name, fixture, contract, result) {
  const entity = contract.entities.reconciliation;
  const reconciliation = fixture.reconciliation;
  if (!requireFields(errors, `${name}.reconciliation`, reconciliation, entity.required)) return;
  requireEnum(
    errors,
    `${name}.reconciliation.resourceState`,
    reconciliation.resourceState,
    entity.resourceStates,
  );
  requireEnum(
    errors,
    `${name}.reconciliation.processState`,
    reconciliation.processState,
    entity.processStates,
  );
  requireEnum(
    errors,
    `${name}.reconciliation.resultState`,
    reconciliation.resultState,
    entity.resultStates,
  );
  if (result) {
    if (reconciliation.runId !== result.runId)
      fail(errors, `${name}.reconciliation.runId: does not match result`);
    if (reconciliation.attemptId !== result.attemptId)
      fail(errors, `${name}.reconciliation.attemptId: does not match result`);
  }
  if (reconciliation.automaticReplayAllowed !== false)
    fail(errors, `${name}.reconciliation: automatic replay is forbidden`);
  if (reconciliation.newExecutionUsesNewIds !== true)
    fail(errors, `${name}.reconciliation: new execution must use new IDs`);
  if (fixture.restartRecoveryClaim !== "state_recovery_after_reopen_only_not_background_reasoning")
    fail(errors, `${name}: restart recovery must not claim background reasoning`);
}

function validateDisposition(errors, name, fixture, contract) {
  const entity = contract.entities.sessionDisposition;
  const disposition = fixture.sessionDisposition;
  if (!requireFields(errors, `${name}.sessionDisposition`, disposition, entity.required)) return;
  requireEnum(errors, `${name}.sessionDisposition.state`, disposition.state, entity.states);
  if (disposition.redirectToActiveConversation !== false)
    fail(errors, `${name}.sessionDisposition: redirect to active conversation is forbidden`);
  if (["archived", "removed"].includes(disposition.state) && disposition.tombstoneRetained !== true)
    fail(
      errors,
      `${name}.sessionDisposition: archived/removed session requires tombstone retention`,
    );
  if (
    !["archived", "removed"].includes(disposition.state) &&
    disposition.tombstoneRetained === true
  )
    fail(errors, `${name}.sessionDisposition: tombstone without archived/removed state`);
}

export function validateRev012Fixture(name, fixture, contract, errors = []) {
  const result = validateResult(errors, name, fixture, contract);
  const outbox = validateOutbox(errors, name, fixture, contract, result);
  validatePublicationAttempts(errors, name, fixture, outbox);
  validateProjection(errors, name, fixture, contract, result, outbox);
  validateReconciliation(errors, name, fixture, contract, result);
  validateDisposition(errors, name, fixture, contract);
  return errors;
}

export function validateRev012DeliveryContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "scope must explicitly deny production implementation or execution proof");
  for (const key of [
    "persistBeforeVisualNotification",
    "sameKeyDifferentPayloadRejected",
    "neverRedirectToActiveConversation",
    "noHiddenModelTurn",
    "mediaPublishedOnlyAfterDurableImport",
    "partialMediaNeverAnnouncedAvailable",
    "uncertainResultNeverReplayedAutomatically",
    "restartRecoveryIsNotBackgroundReasoning",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  if (!document?.composition?.rev007?.some((item) => item.includes("uncertain")))
    fail(errors, "composition.rev007 must preserve uncertain-result discipline");
  if (!document?.composition?.rev009?.some((item) => item.includes("durable")))
    fail(errors, "composition.rev009 must preserve durable-media discipline");
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateRev012Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const deliveryInput = process.argv[3];
  if (!input) {
    console.error(
      "usage: node validate-rev012-delivery-contract.mjs CONTRACT.json [DELIVERY.json]",
    );
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = deliveryInput
    ? (() => {
        const errors = validateRev012Fixture(
          deliveryInput,
          JSON.parse(readFileSync(deliveryInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev012DeliveryContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
