import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev004RuntimeContract } from "./validate-rev004-runtime-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev004-runtime-manager-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev004-runtime-manager-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev004RuntimeContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-004 structural fixtures are valid without claiming production execution", () => {
  const result = validateRev004RuntimeContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
  expect(Object.keys(contract.fixtures).sort()).toEqual([
    "crashDuringInstallOutcomeUnknown",
    "externalCompatibleCancellationPreservesOtherConsumer",
    "sharedCompatiblePreparation",
  ]);
});

test("operations API contains the proposed Praxis contract methods", () => {
  const invalid = cloneContract();
  invalid.operationsApi.methods = invalid.operationsApi.methods.filter(
    (method) => method !== "cancelConsumer",
  );
  expectInvalid(invalid, "operationsApi missing cancelConsumer");

  const kiriCommands = cloneContract();
  kiriCommands.operationsApi.namesArePraxisContractNotExistingKiriCommands = false;
  expectInvalid(kiriCommands, "not existing Kiri commands");
});

test("same requestId cannot resolve different operations and compatible requests share one installer", () => {
  const divergent = cloneContract();
  divergent.fixtures.sharedCompatiblePreparation.ensureReadyAttempts[1].operationId =
    "operation-other";
  expectInvalid(divergent, "same requestId resolved a different operationId");

  const duplicateInstaller = cloneContract();
  duplicateInstaller.fixtures.sharedCompatiblePreparation.ensureReadyAttempts[2].outcome =
    "started_single_flight";
  expectInvalid(duplicateInstaller, "started multiple installers");
});

test("leases are per consumer, compatible and tied to operation installation", () => {
  const duplicate = cloneContract();
  duplicate.fixtures.sharedCompatiblePreparation.consumerLeases[1].consumerId = "consumer-review-a";
  expectInvalid(duplicate, "duplicate consumer lease");

  const wrongOperation = cloneContract();
  wrongOperation.fixtures.sharedCompatiblePreparation.consumerLeases[0].operationId =
    "operation-other";
  expectInvalid(wrongOperation, "consumerLeases[0].operationId: does not match operation");

  const incompatible = cloneContract();
  incompatible.fixtures.sharedCompatiblePreparation.consumerLeases[1].compatibleProfileKey =
    "other-profile";
  expectInvalid(incompatible, "incompatible profiles share one installation");
});

test("consumer cancellation persists intent and cannot stop shared or external installation", () => {
  const stopShared = cloneContract();
  stopShared.fixtures.externalCompatibleCancellationPreservesOtherConsumer.consumerCancellation.stopSharedInstallation = true;
  expectInvalid(stopShared, "consumer cancellation cannot stop shared installation");

  const noIntent = cloneContract();
  noIntent.fixtures.externalCompatibleCancellationPreservesOtherConsumer.consumerCancellation.cancelIntentPersisted = false;
  expectInvalid(noIntent, "cancel intent must persist before cancellation effects");

  const wrongConsumer = cloneContract();
  wrongConsumer.fixtures.externalCompatibleCancellationPreservesOtherConsumer.consumerCancellation.consumerId =
    "consumer-other";
  expectInvalid(wrongConsumer, "does not match cancelled lease");

  const externalStop = cloneContract();
  externalStop.fixtures.externalCompatibleCancellationPreservesOtherConsumer.installationCoexistence.externalInstallationSilentlyStopped = true;
  expectInvalid(externalStop, "external installation cannot be silently stopped");
});

test("mutation intent persists before dispatch and uncertain mutations are never replayed", () => {
  const noIntent = cloneContract();
  noIntent.fixtures.crashDuringInstallOutcomeUnknown.mutationIntents[0].persistedBeforeDispatch = false;
  expectInvalid(noIntent, "mutation intent must persist before dispatch");

  const replay = cloneContract();
  replay.fixtures.crashDuringInstallOutcomeUnknown.mutationIntents[0].automaticReplayAllowed = true;
  expectInvalid(replay, "uncertain mutation cannot be replayed automatically");

  const noReconcile = cloneContract();
  noReconcile.fixtures.crashDuringInstallOutcomeUnknown.reconciliation.actualStateConsultedBeforeMutation = false;
  expectInvalid(noReconcile, "actual state must be consulted");
});

test("uncertain mutation requires outcome_unknown and no repeated uncertain mutation", () => {
  const wrongState = cloneContract();
  wrongState.fixtures.crashDuringInstallOutcomeUnknown.operation.state = "preparing";
  expectInvalid(wrongState, "uncertain mutation requires outcome_unknown");

  const repeated = cloneContract();
  repeated.fixtures.crashDuringInstallOutcomeUnknown.reconciliation.repeatedUncertainMutation = true;
  expectInvalid(repeated, "uncertain mutation cannot be repeated");
});

test("READY requires observed endpoint and all declared capability probes", () => {
  const noProbes = cloneContract();
  noProbes.fixtures.sharedCompatiblePreparation.readiness.capabilityProbesObserved = false;
  expectInvalid(noProbes, "READY requires observed capability probes");

  const missingCapability = cloneContract();
  missingCapability.fixtures.sharedCompatiblePreparation.readiness.capabilities.browserCapture = false;
  expectInvalid(missingCapability, "READY requires true");

  const endpointDown = cloneContract();
  endpointDown.fixtures.sharedCompatiblePreparation.readiness.endpointResponding = false;
  expectInvalid(endpointDown, "READY requires endpoint probe");
});

test("endpoint and cleanup boundaries forbid global mutation and silent external changes", () => {
  const globalContext = cloneContract();
  globalContext.fixtures.sharedCompatiblePreparation.installationCoexistence.mutatesGlobalDockerContext = true;
  expectInvalid(globalContext, "global Docker context mutation is forbidden");

  const prune = cloneContract();
  prune.fixtures.sharedCompatiblePreparation.installationCoexistence.usesGlobalPrune = true;
  expectInvalid(prune, "global prune is forbidden");

  const externalUpdate = cloneContract();
  externalUpdate.fixtures.sharedCompatiblePreparation.installationCoexistence.externalInstallationSilentlyUpdated = true;
  expectInvalid(externalUpdate, "external installation cannot be silently updated");
});

test("automatic bootstrap must use REV-002-proven methods and not external assistant windows", () => {
  const assistant = cloneContract();
  assistant.fixtures.sharedCompatiblePreparation.bootstrapMethod.requiresExternalAssistantWindow = true;
  expectInvalid(assistant, "external assistant window is not automatic bootstrap");

  const unprovenReady = cloneContract();
  unprovenReady.fixtures.sharedCompatiblePreparation.bootstrapMethod.provenByRev002Harness = false;
  expectInvalid(unprovenReady, "READY requires a REV-002-proven mechanism");

  const promoted = cloneContract();
  promoted.fixtures.sharedCompatiblePreparation.bootstrapMethod.runtimePassIsRuntimeManagerHomologation = true;
  expectInvalid(promoted, "cannot become RuntimeManager homologation");
});

test("error reports preserve operation, observed cause and sanitized diagnostic boundaries", () => {
  const unsanitized = cloneContract();
  unsanitized.fixtures.crashDuringInstallOutcomeUnknown.errors[0].sanitized = false;
  expectInvalid(unsanitized, "diagnostics must be sanitized");

  const secret = cloneContract();
  secret.fixtures.crashDuringInstallOutcomeUnknown.errors[0].containsSecrets = true;
  expectInvalid(secret, "diagnostics cannot contain secrets");

  const missingRef = cloneContract();
  missingRef.fixtures.crashDuringInstallOutcomeUnknown.errors[0].diagnosticId = "diag-other";
  expectInvalid(missingRef, "missing from operation diagnosticRefs");
});

test("updates require consumer coordination and are never data rollback by binary swap", () => {
  const rollback = cloneContract();
  rollback.fixtures.sharedCompatiblePreparation.updateCoordination.binarySwapIsDataRollback = true;
  expectInvalid(rollback, "binary swap is not data rollback");

  const uncoordinated = cloneContract();
  uncoordinated.fixtures.sharedCompatiblePreparation.updateCoordination.updatePending = true;
  uncoordinated.fixtures.sharedCompatiblePreparation.updateCoordination.consumersQuiescedOrPermit = false;
  expectInvalid(uncoordinated, "update requires quiesced/permissioned consumers");
});

test("malformed fixtures fail closed instead of crashing the validator", () => {
  const invalid = cloneContract();
  invalid.fixtures.sharedCompatiblePreparation = null;
  expectInvalid(invalid, "fixture object missing");
});

test("assessment states contract-only accounting and separates REV-002 from REV-004", () => {
  expect(assessment).toContain("não** implementa serviço Rust/sidecar");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain("REV-004 não rediz prova de plataforma");
  expect(assessment).toContain("runtime-pass` a homologação");
  expect(assessment).toContain("READY somente depois de capacidades");
  expect(assessment).toContain("Sem ambiente representativo, a capacidade fica bloqueada");
});
