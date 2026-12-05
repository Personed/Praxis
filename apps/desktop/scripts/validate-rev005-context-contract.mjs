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

function safeRelativePath(path) {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    !path.startsWith("/") &&
    !/^[A-Za-z]:/.test(path) &&
    !path.split(/[\\/]+/).includes("..")
  );
}

function validateContextBundle(errors, name, fixture, contract) {
  const entity = contract.entities.reviewContextBundle;
  const bundle = fixture.contextBundle;
  if (!requireFields(errors, `${name}.contextBundle`, bundle, entity.required)) return null;
  if (bundle.integralHistoryAuthoritative !== true)
    fail(errors, `${name}.contextBundle: summary must not replace integral history`);
  if (!Number.isSafeInteger(bundle.historyCursor) || bundle.historyCursor < 1)
    fail(errors, `${name}.contextBundle.historyCursor: must be a positive integer`);
  for (const field of [
    "acceptanceCriteria",
    "instructionRefs",
    "decisionRefs",
    "attachmentRefs",
    "omissions",
  ]) {
    if (!Array.isArray(bundle[field]))
      fail(errors, `${name}.contextBundle.${field}: must be an array`);
  }
  for (const field of [
    "contextSnapshotId",
    "originSessionId",
    "originAgentRunId",
    "originMessageId",
    "objective",
  ]) {
    if (typeof bundle[field] !== "string" || bundle[field].length === 0)
      fail(errors, `${name}.contextBundle.${field}: must be a non-empty string`);
  }
  return bundle;
}

function validateHistory(errors, name, fixture, contract, cursor) {
  const entity = contract.entities.historyPage;
  const pages = Array.isArray(fixture.historyPages) ? fixture.historyPages : [];
  const seenEvents = new Set();
  let expectedStart = 1;
  let reachesCursor = false;
  if (pages.length === 0) fail(errors, `${name}.historyPages: at least one page required`);
  for (const [index, page] of pages.entries()) {
    const label = `${name}.historyPages[${index}]`;
    if (!requireFields(errors, label, page, entity.required)) continue;
    if (!Number.isSafeInteger(page.startCursor) || !Number.isSafeInteger(page.endCursor))
      fail(errors, `${label}: cursors must be integers`);
    if (page.startCursor !== expectedStart)
      fail(errors, `${label}: cursor sequence is not contiguous`);
    if (page.endCursor < page.startCursor) fail(errors, `${label}: endCursor before startCursor`);
    if (!Array.isArray(page.eventIds)) fail(errors, `${label}.eventIds: must be an array`);
    for (const eventId of page.eventIds ?? []) {
      if (seenEvents.has(eventId)) fail(errors, `${label}.eventIds: duplicate ${eventId}`);
      seenEvents.add(eventId);
    }
    expectedStart = page.endCursor + 1;
    if (page.endCursor === cursor && page.completeThroughCursor === true) reachesCursor = true;
  }
  if (!reachesCursor)
    fail(errors, `${name}.historyPages: pages do not reach the fixed cursor exactly`);
}

function validateSourceSnapshot(errors, name, fixture, contract) {
  const entity = contract.entities.sourceSnapshot;
  const snapshot = fixture.sourceSnapshot;
  if (!requireFields(errors, `${name}.sourceSnapshot`, snapshot, entity.required)) return;
  requireEnum(
    errors,
    `${name}.sourceSnapshot.identityDerivedFrom`,
    snapshot.identityDerivedFrom,
    entity.identityValues,
  );
  requireEnum(
    errors,
    `${name}.sourceSnapshot.mutationDuringCapture`,
    snapshot.mutationDuringCapture,
    entity.mutationValues,
  );
  if (snapshot.mutationDuringCapture === "detected_invalidated")
    fail(errors, `${name}.sourceSnapshot: invalidated capture cannot be accepted`);
  if (snapshot.captureConsistent !== true)
    fail(errors, `${name}.sourceSnapshot.captureConsistent: before/after validation required`);
  if (snapshot.headSha !== null && snapshot.sourceSnapshotId === snapshot.headSha)
    fail(errors, `${name}.sourceSnapshot: HEAD SHA must not be source content identity`);
  if (!snapshot.baseline || typeof snapshot.baseline !== "object") {
    fail(errors, `${name}.sourceSnapshot.baseline: object missing`);
  } else {
    if (snapshot.baseline.status === "available" && !snapshot.baseline.reference)
      fail(errors, `${name}.sourceSnapshot.baseline: available baseline requires reference`);
    if (snapshot.baseline.status === "unavailable" && !snapshot.baseline.reason)
      fail(
        errors,
        `${name}.sourceSnapshot.baseline: unavailable baseline requires explicit reason`,
      );
    if (!["available", "unavailable"].includes(snapshot.baseline.status))
      fail(errors, `${name}.sourceSnapshot.baseline.status: invalid value`);
  }
  const materialization = snapshot.materialization;
  if (
    !requireFields(
      errors,
      `${name}.sourceSnapshot.materialization`,
      materialization,
      contract.entities.materialization.required,
    )
  )
    return;
  requireEnum(
    errors,
    `${name}.sourceSnapshot.materialization.crossSessionAccess`,
    materialization.crossSessionAccess,
    contract.entities.materialization.crossSessionValues,
  );
  if (materialization.writableBindMountOfOriginal !== false)
    fail(errors, `${name}.materialization: writable bind mount of original is forbidden`);
  if (materialization.copyValidatedAfterCapture !== true)
    fail(errors, `${name}.materialization: copy must be validated after capture`);
  if (materialization.pathEscapeCount !== 0 || materialization.symlinkEscapeCount !== 0)
    fail(errors, `${name}.materialization: path or symlink escapes detected`);
}

function validateManifest(errors, name, fixture, contract) {
  const entity = contract.entities.manifestEntry;
  const entries = Array.isArray(fixture.manifestEntries) ? fixture.manifestEntries : [];
  const paths = new Set();
  if (entries.length === 0) fail(errors, `${name}.manifestEntries: at least one entry required`);
  for (const [index, entry] of entries.entries()) {
    const label = `${name}.manifestEntries[${index}]`;
    if (!requireFields(errors, label, entry, entity.required)) continue;
    requireEnum(errors, `${label}.status`, entry.status, entity.statuses);
    if (!safeRelativePath(entry.path))
      fail(errors, `${label}.path: must be relative and contained`);
    if (paths.has(entry.path)) fail(errors, `${label}.path: duplicate`);
    paths.add(entry.path);
    if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0)
      fail(errors, `${label}.sizeBytes: must be a non-negative integer`);
    if (!/^[0-7]{6}$/.test(entry.mode ?? ""))
      fail(errors, `${label}.mode: must be an octal file mode`);
    if (/^0{64}$/.test(entry.sha256 ?? ""))
      fail(errors, `${label}.sha256: all-zero placeholder forbidden`);
    if (
      entry.sha256 !== null &&
      entry.sha256 !== "unmeasured-contract-placeholder" &&
      !/^[0-9a-f]{64}$/.test(entry.sha256 ?? "")
    )
      fail(errors, `${label}.sha256: must be lowercase hex, null or explicit unmeasured marker`);
    if (entry.sha256 === null && !["deleted", "unavailable"].includes(entry.status))
      fail(errors, `${label}.sha256: null hash is only valid for deleted/unavailable entries`);
  }
}

function validateEditorOverlay(errors, name, fixture, contract) {
  const entity = contract.entities.editorOverlay;
  const overlay = fixture.editorOverlay;
  if (!requireFields(errors, `${name}.editorOverlay`, overlay, entity.required)) return;
  if (overlay.originalFilesMutated !== false)
    fail(errors, `${name}.editorOverlay: capture must not mutate original files`);
  if (!Array.isArray(overlay.buffers))
    fail(errors, `${name}.editorOverlay.buffers: must be an array`);
  if (overlay.overlayApplied === true) {
    if (overlay.capable !== true || overlay.reliableRevision !== true)
      fail(errors, `${name}.editorOverlay: overlay requires reliable content and revision`);
    if (overlay.buffers.length === 0)
      fail(errors, `${name}.editorOverlay: overlayApplied requires at least one buffer`);
  }
  if (
    (overlay.capable !== true || overlay.reliableRevision !== true) &&
    overlay.diskFallbackDeclared !== true
  )
    fail(
      errors,
      `${name}.editorOverlay: unreliable or unavailable buffer must declare disk version`,
    );
  for (const [index, buffer] of (overlay.buffers ?? []).entries()) {
    const label = `${name}.editorOverlay.buffers[${index}]`;
    if (!safeRelativePath(buffer.path))
      fail(errors, `${label}.path: must be relative and contained`);
    if (buffer.originalWriteAllowed !== false)
      fail(errors, `${label}: writing the original buffer/file is forbidden`);
    if (typeof buffer.revision !== "string" || buffer.revision.length === 0)
      fail(errors, `${label}.revision: missing trusted revision`);
  }
}

function validateOmissionsAndSecrets(errors, name, fixture, contract) {
  const boundary = fixture.secretBoundary;
  if (
    !requireFields(
      errors,
      `${name}.secretBoundary`,
      boundary,
      contract.entities.secretBoundary.required,
    )
  )
    return;
  if (boundary.modelContextContainsSecrets !== false)
    fail(errors, `${name}.secretBoundary: secrets must stay outside model context`);
  if (boundary.crossSessionAccess !== "denied")
    fail(errors, `${name}.secretBoundary: cross-session access must be denied`);
  const omissions = fixture.contextBundle?.omissions ?? [];
  const unavailabilities = Array.isArray(fixture.unavailabilities) ? fixture.unavailabilities : [];
  const hasEditorOmission =
    omissions.some((item) => item.kind === "editor_buffer") ||
    unavailabilities.some((item) => item.kind === "editor_buffer");
  if (
    fixture.editorOverlay?.overlayApplied !== true &&
    !hasEditorOmission &&
    fixture.editorOverlay?.capable !== true
  )
    fail(errors, `${name}: unavailable editor capture requires explicit omission/unavailability`);
  for (const [index, exclusion] of (fixture.exclusions ?? []).entries()) {
    const label = `${name}.exclusions[${index}]`;
    if (!safeRelativePath(exclusion.path))
      fail(errors, `${label}.path: must be relative and contained`);
    if (exclusion.omitted !== true) fail(errors, `${label}: exclusion must be explicit`);
    if (typeof exclusion.reason !== "string" || exclusion.reason.length === 0)
      fail(errors, `${label}.reason: missing`);
  }
}

export function validateRev005Fixture(name, fixture, contract, errors = []) {
  const bundle = validateContextBundle(errors, name, fixture, contract);
  if (bundle) validateHistory(errors, name, fixture, contract, bundle.historyCursor);
  validateSourceSnapshot(errors, name, fixture, contract);
  validateManifest(errors, name, fixture, contract);
  validateEditorOverlay(errors, name, fixture, contract);
  validateOmissionsAndSecrets(errors, name, fixture, contract);
  return errors;
}

export function validateRev005ContextContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "scope must explicitly deny production implementation or execution proof");
  if (!document?.integrationWithRev007?.produces?.includes("sourceSnapshotId"))
    fail(errors, "integrationWithRev007 must produce sourceSnapshotId provenance");
  if (!document?.integrationWithRev007?.produces?.includes("contextSnapshotId"))
    fail(errors, "integrationWithRev007 must produce contextSnapshotId provenance");
  for (const key of [
    "summaryNeverReplacesIntegralHistory",
    "headShaIsNotSourceIdentity",
    "unreliableBufferMustDeclareDiskVersion",
    "captureMustNotMutateOriginal",
    "omissionsMustBeExplicit",
    "secretsStayOutsideModelContext",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateRev005Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const bundleInput = process.argv[3];
  if (!input) {
    console.error("usage: node validate-rev005-context-contract.mjs CONTRACT.json [BUNDLE.json]");
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = bundleInput
    ? (() => {
        const errors = validateRev005Fixture(
          bundleInput,
          JSON.parse(readFileSync(bundleInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev005ContextContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
