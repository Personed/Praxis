import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev011ReviewCardContract } from "./validate-rev011-review-card-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev011-review-card-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev011-review-card-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev011ReviewCardContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-011 structural fixtures are valid without claiming renderer implementation", () => {
  const result = validateRev011ReviewCardContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
});

test("card remains in original session and does not create second chat owner", () => {
  const moved = cloneContract();
  moved.fixtures.completedWithoutFindings.card.displayedSessionId = "active-other";
  expectInvalid(moved, "card must remain in original session");

  const owner = cloneContract();
  owner.fixtures.completedWithoutFindings.card.secondChatOwnerIntroduced = true;
  expectInvalid(owner, "secondChatOwnerIntroduced: must remain false");
});

test("completion does not inject hidden model turn and sample data is never evidence", () => {
  const hidden = cloneContract();
  hidden.fixtures.completedWithoutFindings.card.hiddenTurnInjected = true;
  expectInvalid(hidden, "hiddenTurnInjected: must remain false");

  const sample = cloneContract();
  sample.fixtures.completedWithoutFindings.card.sampleDataPresentedAsEvidence = true;
  expectInvalid(sample, "sampleDataPresentedAsEvidence: must remain false");
});

test("coverage distinguishes renderer services native Tauri and tested snapshot", () => {
  const missing = cloneContract();
  delete missing.fixtures.completedWithoutFindings.card.coverage.tauriNative;
  expectInvalid(missing, "coverage.tauriNative: missing");

  const snapshot = cloneContract();
  snapshot.fixtures.completedWithoutFindings.card.coverage.snapshotId = "snapshot-other";
  expectInvalid(snapshot, "must identify tested snapshot");
});

test("all tests attempts and full report remain accessible without silent truncation", () => {
  const tests = cloneContract();
  tests.fixtures.completedWithoutFindings.navigation.allTestsAccessible = false;
  expectInvalid(tests, "allTestsAccessible: must remain true");

  const truncation = cloneContract();
  truncation.fixtures.completedWithoutFindings.navigation.silentTruncation = true;
  expectInvalid(truncation, "silentTruncation: must remain false");
});

test("video is authenticated seekable downloadable and originals are preserved", () => {
  for (const field of [
    "mediaAuthenticated",
    "originalsPreserved",
    "videoPlayback",
    "seekSupported",
    "downloadSupported",
  ]) {
    const invalid = cloneContract();
    invalid.fixtures.completedWithoutFindings.evidence[field] = false;
    expectInvalid(invalid, `${field}: must remain true`);
  }
});

test("trace and gallery open without privileged bridge or excessive CSP", () => {
  const trace = cloneContract();
  trace.fixtures.completedWithoutFindings.evidence.traceOpenedIsolated = false;
  expectInvalid(trace, "traceOpenedIsolated: must remain true");

  const csp = cloneContract();
  csp.fixtures.completedWithoutFindings.evidence.cspLimitedToRequiredOrigins = false;
  expectInvalid(csp, "cspLimitedToRequiredOrigins: must remain true");
});

test("blocked stale or incomplete state is visible with explanation and action", () => {
  const hidden = cloneContract();
  hidden.fixtures.staleIncompleteMedia.state.visibleOutsideTechnicalDetails = false;
  expectInvalid(hidden, "visibleOutsideTechnicalDetails: must remain true");

  const explanation = cloneContract();
  explanation.fixtures.staleIncompleteMedia.state.explanation = "";
  expectInvalid(explanation, "state.explanation: must be a non-empty string");
});

test("tab switch does not interrupt capture or move delivery; reopen restores state", () => {
  const capture = cloneContract();
  capture.fixtures.completedWithoutFindings.state.captureInterruptedOnTabSwitch = true;
  expectInvalid(capture, "captureInterruptedOnTabSwitch: must remain false");

  const delivery = cloneContract();
  delivery.fixtures.completedWithoutFindings.state.deliveryMovedToActiveSession = true;
  expectInvalid(delivery, "deliveryMovedToActiveSession: must remain false");

  const reopen = cloneContract();
  reopen.fixtures.completedWithoutFindings.state.stateAndFilesRestoredOnReopen = false;
  expectInvalid(reopen, "stateAndFilesRestoredOnReopen: must remain true");
});

test("controls are labeled, keyboard operable, focused and reduced-motion aware", () => {
  for (const field of [
    "controlsLabeled",
    "keyboardOperable",
    "focusVisible",
    "reducedMotionRespected",
  ]) {
    const invalid = cloneContract();
    invalid.fixtures.completedWithoutFindings.accessibility[field] = false;
    expectInvalid(invalid, `${field}: must remain true`);
  }
});

test("assessment preserves dependency composition and honest contract-only accounting", () => {
  expect(assessment).toContain("não** implementa renderer");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain("REV-012");
  expect(assessment).toContain("REV-014");
  expect(assessment).toContain("não contam como homologação");
});
