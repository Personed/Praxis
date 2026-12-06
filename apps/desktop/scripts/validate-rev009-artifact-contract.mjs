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

function safeStorageKey(key) {
  return (
    typeof key === "string" &&
    key.length > 0 &&
    !key.startsWith("/") &&
    !/^[A-Za-z]:/.test(key) &&
    !key.split(/[\\/]+/).includes("..")
  );
}

function validDigest(value) {
  return value === "unmeasured-contract-placeholder" || /^[0-9a-f]{64}$/.test(value ?? "");
}

function validateArtifact(errors, name, fixture, contract) {
  const entity = contract.entities.artifactRecord;
  const artifact = fixture.artifact;
  if (!requireFields(errors, `${name}.artifact`, artifact, entity.required)) return null;
  requireEnum(errors, `${name}.artifact.kind`, artifact.kind, entity.kinds);
  requireEnum(
    errors,
    `${name}.artifact.completeness`,
    artifact.completeness,
    entity.completenessValues,
  );
  for (const field of [
    "artifactId",
    "runId",
    "attemptId",
    "sessionScope",
    "sourceSnapshotId",
    "scenarioId",
    "mediaType",
    "capturePolicyId",
  ]) {
    if (typeof artifact[field] !== "string" || artifact[field].length === 0)
      fail(errors, `${name}.artifact.${field}: must be a non-empty string`);
  }
  if (!Number.isSafeInteger(artifact.sizeBytes) || artifact.sizeBytes < 1)
    fail(errors, `${name}.artifact.sizeBytes: must be positive`);
  if (/^0{64}$/.test(artifact.sha256 ?? ""))
    fail(errors, `${name}.artifact.sha256: all-zero placeholder forbidden`);
  if (!validDigest(artifact.sha256))
    fail(errors, `${name}.artifact.sha256: must be lowercase hex or explicit unmeasured marker`);
  if (!safeStorageKey(artifact.storageKey))
    fail(errors, `${name}.artifact.storageKey: must be host-controlled and contained`);
  if (artifact.eventStoreBlob !== false)
    fail(errors, `${name}.artifact: large artifact bytes must stay out of the event store`);
  if (artifact.autoSentToModel !== false)
    fail(errors, `${name}.artifact: import must not automatically send media to the model`);
  const retention = artifact.retention;
  if (
    !requireFields(
      errors,
      `${name}.artifact.retention`,
      retention,
      contract.entities.retentionPolicy.required,
    )
  )
    return artifact;
  if (!Number.isSafeInteger(retention.quotaBytes) || retention.quotaBytes < 1)
    fail(errors, `${name}.artifact.retention.quotaBytes: must be positive`);
  if (!Number.isSafeInteger(retention.temporaryTtlSeconds) || retention.temporaryTtlSeconds < 1)
    fail(errors, `${name}.artifact.retention.temporaryTtlSeconds: must be positive`);
  if (retention.originalPreserved !== true)
    fail(errors, `${name}.artifact.retention: original evidence must be preserved`);
  if (artifact.derivation !== null && artifact.originalArtifactId === null)
    fail(errors, `${name}.artifact: derived media must reference originalArtifactId`);
  if (artifact.completeness === "complete") {
    if (artifact.importedAt === null)
      fail(errors, `${name}.artifact: complete artifact requires importedAt`);
  } else if (
    typeof artifact.completenessReason !== "string" ||
    artifact.completenessReason.length === 0
  ) {
    fail(errors, `${name}.artifact: incomplete artifact requires explicit reason`);
  }
  return artifact;
}

function validateImport(errors, name, fixture, contract, artifact) {
  const entity = contract.entities.importSession;
  const importSession = fixture.importSession;
  if (!requireFields(errors, `${name}.importSession`, importSession, entity.required)) return;
  requireEnum(errors, `${name}.importSession.state`, importSession.state, entity.states);
  if (!artifact) return;
  if (importSession.artifactId !== artifact.artifactId)
    fail(errors, `${name}.importSession.artifactId: does not match artifact`);
  if (importSession.chunked !== true)
    fail(errors, `${name}.importSession: long media import must use chunks/streams`);
  if (importSession.bufferedEntireFileInMemory !== false)
    fail(errors, `${name}.importSession: full-file memory buffering is forbidden`);
  if (importSession.bytesBeforeMetadataPublication !== true)
    fail(errors, `${name}.importSession: bytes must persist before metadata publication`);
  if (importSession.recoverable !== true)
    fail(errors, `${name}.importSession: import must be recoverable`);
  if (!importSession.idempotencyKey?.includes(artifact.artifactId))
    fail(errors, `${name}.importSession.idempotencyKey: must be tied to artifact identity`);
  if (!Number.isSafeInteger(importSession.memoryBudgetBytes) || importSession.memoryBudgetBytes < 1)
    fail(errors, `${name}.importSession.memoryBudgetBytes: must be positive`);
  if (artifact.sizeBytes > importSession.memoryBudgetBytes && importSession.chunked !== true)
    fail(errors, `${name}.importSession: artifact larger than memory budget requires chunks`);
  if (artifact.completeness === "complete" && importSession.state !== "completed")
    fail(errors, `${name}: complete artifact cannot have non-completed import`);
  if (artifact.completeness !== "complete" && importSession.state === "completed")
    fail(errors, `${name}: partial or failed import cannot publish success`);
  if (
    ["failed_quota", "failed_integrity", "interrupted_recoverable"].includes(importSession.state)
  ) {
    if (artifact.completeness === "complete")
      fail(errors, `${name}: failed/interrupted import cannot produce complete artifact`);
    if (
      typeof importSession.failureReason !== "string" &&
      importSession.state !== "interrupted_recoverable"
    )
      fail(errors, `${name}.importSession.failureReason: explicit reason required`);
  }
}

function validateReadAccess(errors, name, fixture, contract, artifact) {
  const entity = contract.entities.readAccess;
  const access = fixture.readAccess;
  if (!requireFields(errors, `${name}.readAccess`, access, entity.required)) return;
  if (!artifact) return;
  if (access.artifactId !== artifact.artifactId)
    fail(errors, `${name}.readAccess.artifactId: does not match artifact`);
  if (access.sessionScope !== artifact.sessionScope)
    fail(errors, `${name}.readAccess.sessionScope: cross-scope read`);
  if (access.authorized !== true)
    fail(errors, `${name}.readAccess: fixture access must be authorized`);
  if (access.supportsRange !== true)
    fail(errors, `${name}.readAccess: Range or equivalent is required`);
  if (
    !Number.isSafeInteger(access.rangeStart) ||
    !Number.isSafeInteger(access.rangeEnd) ||
    access.rangeEnd < access.rangeStart
  )
    fail(errors, `${name}.readAccess: invalid range`);
  if (access.rangeEnd >= artifact.sizeBytes)
    fail(errors, `${name}.readAccess: range exceeds artifact size`);
  if (access.viewerSeparatedFromPrivilegedBridge !== true)
    fail(errors, `${name}.readAccess: viewer must remain separated from privileged bridge`);
  if (artifact.completeness === "complete" && access.downloadDigestMatches !== true)
    fail(errors, `${name}.readAccess: complete artifact download must match digest`);
}

export function validateRev009Fixture(name, fixture, contract, errors = []) {
  const artifact = validateArtifact(errors, name, fixture, contract);
  validateImport(errors, name, fixture, contract, artifact);
  validateReadAccess(errors, name, fixture, contract, artifact);
  return errors;
}

export function validateRev009ArtifactContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "partial_host_store_implemented_not_homologated")
    fail(errors, "status must remain partial_host_store_implemented_not_homologated in this slice");
  if (
    typeof document?.scope !== "string" ||
    !document.scope.includes("Kiri-export integration") ||
    !document.scope.includes("container-removal durability proof") ||
    !document.scope.includes("REV-009 homologation")
  )
    fail(
      errors,
      "scope must explicitly deny end-to-end proof, durability proof and REV-009 homologation claims",
    );
  for (const key of [
    "legacy10MiBLimitDoesNotApply",
    "largeBlobsStayOutOfEventStore",
    "importDoesNotAutoSendMediaToModel",
    "digestMeasuredAtImport",
    "partialFailureNeverPublishesSuccess",
    "derivedMediaNeverReplacesOriginal",
    "pathAndSymlinkEscapeDenied",
    "crossScopeReadDenied",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  if (!document?.composition?.rev003?.some((item) => item.includes("realpath")))
    fail(errors, "composition.rev003 must preserve realpath containment");
  if (!document?.composition?.rev007?.some((item) => item.includes("runId")))
    fail(errors, "composition.rev007 must preserve run provenance");
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  let hasLongVideo = false;
  for (const [name, fixture] of fixtures) {
    validateRev009Fixture(name, fixture, document, errors);
    if (fixture.artifact?.kind === "video" && fixture.artifact.sizeBytes > 10 * 1024 * 1024)
      hasLongVideo = true;
  }
  if (!hasLongVideo) fail(errors, "at least one video fixture must exceed the legacy 10 MiB limit");
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const artifactInput = process.argv[3];
  if (!input) {
    console.error(
      "usage: node validate-rev009-artifact-contract.mjs CONTRACT.json [ARTIFACT_FIXTURE.json]",
    );
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = artifactInput
    ? (() => {
        const errors = validateRev009Fixture(
          artifactInput,
          JSON.parse(readFileSync(artifactInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev009ArtifactContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
