import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev010QaAdapterContract } from "./validate-rev010-qa-adapter-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev010-qa-adapter-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev010-qa-adapter-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev010QaAdapterContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-010 structural fixtures are valid without claiming production QA integration", () => {
  const result = validateRev010QaAdapterContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
});

test("facts are typed, authenticated and produced by eligible Kiri executor", () => {
  const unauthenticated = cloneContract();
  unauthenticated.fixtures.passedButVideoMissing.fact.authenticated = false;
  expectInvalid(unauthenticated, "facts must be authenticated");

  const executor = cloneContract();
  executor.fixtures.passedButVideoMissing.fact.executor = "bash";
  expectInvalid(executor, "only typed Kiri runner facts are eligible");

  const ended = cloneContract();
  ended.fixtures.passedButVideoMissing.fact.endedByEligibleExecutor = false;
  expectInvalid(ended, "must start and end in the eligible executor");
});

test("Kiri facts never reuse false bash or terminal labels", () => {
  const bash = cloneContract();
  bash.fixtures.passedButVideoMissing.mapping.usesFalseBashLabel = true;
  expectInvalid(bash, "false bash/terminal_run labels");

  const terminal = cloneContract();
  terminal.fixtures.passedButVideoMissing.mapping.usesFalseTerminalRunLabel = true;
  expectInvalid(terminal, "false bash/terminal_run labels");
});

test("zero tests cannot satisfy required validation", () => {
  const approved = cloneContract();
  approved.fixtures.zeroTestsRejected.mapping.accepted = true;
  approved.fixtures.zeroTestsRejected.mapping.verdict = "passed";
  approved.fixtures.zeroTestsRejected.mapping.rejectionReason = null;
  expectInvalid(approved, "zero tests cannot satisfy required validation");
});

test("model text alone cannot approve execution", () => {
  const invalid = cloneContract();
  invalid.fixtures.passedButVideoMissing.fact.modelTextOnly = true;
  expectInvalid(invalid, "model text is not execution");
});

test("missing required media blocks full delivery without inventing assertion failure", () => {
  const full = cloneContract();
  full.fixtures.passedButVideoMissing.mapping.deliveryAcceptance = "fully_accepted";
  expectInvalid(full, "incomplete evidence cannot be fully accepted");

  const verdict = cloneContract();
  verdict.fixtures.passedButVideoMissing.mapping.verdict = "failed";
  expectInvalid(verdict, "missing media cannot invent a test failure");
});

test("historical pass does not transfer to divergent workspace bytes", () => {
  const validity = cloneContract();
  validity.fixtures.workspaceChangedAfterPass.mapping.workspaceValidity =
    "valid_for_current_workspace";
  expectInvalid(validity, "divergent bytes cannot remain current-valid");

  const delivery = cloneContract();
  delivery.fixtures.workspaceChangedAfterPass.mapping.deliveryAcceptance = "fully_accepted";
  expectInvalid(delivery, "divergent workspace is historical-only");
});

test("compact projection never exceeds or truncates integral ledger totals", () => {
  const events = cloneContract();
  events.fixtures.passedButVideoMissing.mapping.projectionEventCount = 521;
  expectInvalid(events, "projection cannot exceed integral ledger count");

  const totals = cloneContract();
  totals.fixtures.passedButVideoMissing.mapping.totalsPreserved = false;
  expectInvalid(totals, "totalsPreserved: must remain true");

  const paging = cloneContract();
  paging.fixtures.passedButVideoMissing.mapping.paginationOrExportAvailable = false;
  expectInvalid(paging, "paginationOrExportAvailable: must remain true");
});

test("test or baseline tampering is visible but never proof of correction", () => {
  const invalid = cloneContract();
  invalid.fixtures.workspaceChangedAfterPass.tamper.countsAsProofOfFix = true;
  expectInvalid(invalid, "cannot count as proof of fix");
});

test("assessment preserves dependency composition and honest contract-only accounting", () => {
  expect(assessment).toContain("não** implementa adapter");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain("REV-008");
  expect(assessment).toContain("REV-009");
  expect(assessment).toContain("não contam como homologação");
});
