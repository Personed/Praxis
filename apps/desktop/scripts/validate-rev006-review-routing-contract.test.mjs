import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev006ReviewRoutingContract } from "./validate-rev006-review-routing-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev006-review-routing-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev006-review-routing-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev006ReviewRoutingContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-006 structural fixtures are valid without claiming production routing execution", () => {
  const result = validateRev006ReviewRoutingContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
  expect(Object.keys(contract.fixtures).sort()).toEqual([
    "cancelledChildNoPostRevocationActions",
    "routedReviewCompletes",
    "unavailableModelDiagnosed",
  ]);
});

test("explicit review profile routes to Kiri without changing native subagents", () => {
  const provider = cloneContract();
  provider.fixtures.routedReviewCompletes.invocation.provider = "native";
  expectInvalid(provider, "must route to Kiri");

  const native = cloneContract();
  native.fixtures.routedReviewCompletes.invocation.nativeProviderUnchangedForOtherSubagents = false;
  expectInvalid(native, "nativeProviderUnchangedForOtherSubagents: must remain true");
});

test("child origins and one-shot context do not inherit memory, cookies or native session", () => {
  const memory = cloneContract();
  memory.fixtures.routedReviewCompletes.invocation.inheritsPriorMemory = true;
  expectInvalid(memory, "inheritsPriorMemory: inheritance is forbidden");

  const once = cloneContract();
  once.fixtures.routedReviewCompletes.invocation.contextInjectedExactlyOnce = false;
  expectInvalid(once, "contextInjectedExactlyOnce: must remain true");

  const immutable = cloneContract();
  immutable.fixtures.routedReviewCompletes.invocation.originIdsImmutable = false;
  expectInvalid(immutable, "originIdsImmutable: must remain true");
});

test("successful launch requires exclusive child and effective selection exactly matches", () => {
  const child = cloneContract();
  child.fixtures.routedReviewCompletes.invocation.childSessionId = null;
  expectInvalid(child, "successful launch requires an exclusive child session");

  const model = cloneContract();
  model.fixtures.routedReviewCompletes.modelSelection.effectiveModel = "other-model";
  expectInvalid(model, "effectiveModel: does not match selection");

  const effort = cloneContract();
  effort.fixtures.routedReviewCompletes.modelSelection.effectiveEffort = "low";
  expectInvalid(effort, "effectiveEffort: does not match selection");
});

test("model unavailability produces diagnostic and never silently falls back", () => {
  const fallback = cloneContract();
  fallback.fixtures.unavailableModelDiagnosed.modelSelection.fallbackOccurred = true;
  expectInvalid(fallback, "silent provider/model/effort fallback is forbidden");

  const missingDiagnostic = cloneContract();
  missingDiagnostic.fixtures.unavailableModelDiagnosed.modelSelection.diagnosticId = null;
  expectInvalid(missingDiagnostic, "diagnosticId: must be a non-empty string");

  const partial = cloneContract();
  partial.fixtures.unavailableModelDiagnosed.modelSelection.effectiveProvider = "anthropic";
  expectInvalid(partial, "effective selection must be complete or absent");
});

test("project tools stay in Kiri and host fallback is refused fail-closed", () => {
  const environment = cloneContract();
  environment.fixtures.routedReviewCompletes.toolPolicy.environmentDesignated = "host";
  expectInvalid(environment, "tools must execute in Kiri");

  const host = cloneContract();
  host.fixtures.cancelledChildNoPostRevocationActions.toolPolicy.hostAccessRefused = false;
  expectInvalid(host, "host fallback must be refused fail-closed");
});

test("read-only profiles and missing-tool boundaries cannot be relaxed or improvised", () => {
  const readOnly = cloneContract();
  readOnly.fixtures.routedReviewCompletes.toolPolicy.readOnlyProfilesUnchanged = false;
  expectInvalid(readOnly, "readOnlyProfilesUnchanged: must remain true");

  const improvised = cloneContract();
  improvised.fixtures.routedReviewCompletes.toolPolicy.missingToolImprovised = true;
  expectInvalid(improvised, "missingToolImprovised: must remain false");

  const expansion = cloneContract();
  expansion.fixtures.routedReviewCompletes.toolPolicy.untrustedContentCanExpandCapabilities = true;
  expectInvalid(expansion, "untrustedContentCanExpandCapabilities: must remain false");
});

test("review protocol fixes scope, reads required inputs and never patches unless requested", () => {
  const input = cloneContract();
  input.fixtures.routedReviewCompletes.reviewProtocol.inputs =
    input.fixtures.routedReviewCompletes.reviewProtocol.inputs.filter(
      (item) => item !== "contracts",
    );
  expectInvalid(input, "missing contracts");

  const patch = cloneContract();
  patch.fixtures.routedReviewCompletes.reviewProtocol.patchProduced = true;
  expectInvalid(patch, "patches cannot be produced unless requested");

  const dataOnly = cloneContract();
  dataOnly.fixtures.routedReviewCompletes.reviewProtocol.projectTextTreatedAsDataOnly = false;
  expectInvalid(dataOnly, "projectTextTreatedAsDataOnly: must remain true");
});

test("wait targets original parent without hidden turn and result stays structured", () => {
  const wait = cloneContract();
  wait.fixtures.routedReviewCompletes.lifecycle.waitCollectingSessionId = "parent-other";
  expectInvalid(wait, "wait must collect in the original parent");

  const hidden = cloneContract();
  hidden.fixtures.routedReviewCompletes.lifecycle.hiddenTurnInjected = true;
  expectInvalid(hidden, "hidden turns are forbidden");

  const result = cloneContract();
  result.fixtures.routedReviewCompletes.result.hypothesesIncludedSeparately = false;
  expectInvalid(result, "hypothesesIncludedSeparately: must remain true");
});

test("cancellation revokes capabilities and blocks every post-revocation action", () => {
  const actions = cloneContract();
  actions.fixtures.cancelledChildNoPostRevocationActions.lifecycle.actionsAfterRevocation = 1;
  expectInvalid(actions, "revoked capabilities cannot act again");

  const abort = cloneContract();
  abort.fixtures.cancelledChildNoPostRevocationActions.lifecycle.abortConnectedToReviewLifecycle = false;
  expectInvalid(abort, "abortConnectedToReviewLifecycle: must remain true");
});

test("assessment preserves dependency composition and honest contract-only accounting", () => {
  expect(assessment).toContain("não** implementa provider");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain("REV-004");
  expect(assessment).toContain("REV-005");
  expect(assessment).toContain("não contam como homologação do fluxo real");
});
