import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev015ResourcesContract } from "./validate-rev015-resources-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev015-resources-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev015-resources-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev015ResourcesContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-015 structural fixtures are valid without claiming production execution", () => {
  const result = validateRev015ResourcesContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
  expect(Object.keys(contract.fixtures).sort()).toEqual([
    "concurrentIsolatedCancellation",
    "crashDuringExportOutcomeUncertain",
  ]);
});

test("owned resources carry run/installation ownership labels", () => {
  const invalid = cloneContract();
  delete invalid.fixtures.concurrentIsolatedCancellation.resources[0].labels["praxis.reviewRunId"];
  expectInvalid(invalid, "missing/mismatched reviewRunId ownership label");

  const noInstallation = cloneContract();
  delete noInstallation.fixtures.concurrentIsolatedCancellation.resources[0].labels[
    "praxis.installationId"
  ];
  expectInvalid(noInstallation, "missing/mismatched installationId ownership label");

  const noGeneration = cloneContract();
  noGeneration.fixtures.concurrentIsolatedCancellation.resources[0].generation = 0;
  expectInvalid(noGeneration, "generation: must be a positive integer");
});

test("work volumes and browser profiles are exclusive to each review", () => {
  const invalid = cloneContract();
  invalid.fixtures.concurrentIsolatedCancellation.resources[1].exclusiveToRun = false;
  expectInvalid(invalid, "work volume/browser profile must be exclusive");
});

test("shared or external resources are never cleanup eligible or stopped by cancellation", () => {
  const invalid = cloneContract();
  invalid.fixtures.concurrentIsolatedCancellation.resources[4].cleanupEligible = true;
  expectInvalid(invalid, "shared/external resource cannot be cleanup eligible");

  const stopped = cloneContract();
  stopped.fixtures.concurrentIsolatedCancellation.resources[4].state = "stopped";
  expectInvalid(stopped, "cancellation cannot stop/remove shared or external resources");
});

test("quota overflow identifies impact, preserves report reserve and never triggers global cleanup", () => {
  const noImpact = cloneContract();
  noImpact.fixtures.crashDuringExportOutcomeUncertain.quotas.find(
    (quota) => quota.dimension === "evidence",
  ).impact = "none";
  expectInvalid(noImpact, "exceeded quota must identify impact");

  const noReserve = cloneContract();
  noReserve.fixtures.crashDuringExportOutcomeUncertain.quotas.find(
    (quota) => quota.dimension === "evidence",
  ).reportReservePreserved = false;
  expectInvalid(noReserve, "must preserve minimum report/index capacity");

  const global = cloneContract();
  global.fixtures.crashDuringExportOutcomeUncertain.quotas.find(
    (quota) => quota.dimension === "evidence",
  ).globalCleanupTriggered = true;
  expectInvalid(global, "cannot trigger global cleanup");

  const missingEngine = cloneContract();
  missingEngine.fixtures.concurrentIsolatedCancellation.quotas =
    missingEngine.fixtures.concurrentIsolatedCancellation.quotas.filter(
      (quota) => quota.dimension !== "engine",
    );
  expectInvalid(missingEngine, "missing engine quota dimension");
});

test("cancellation persists intent, blocks new actions and never treats timeout as termination proof", () => {
  const noIntent = cloneContract();
  noIntent.fixtures.concurrentIsolatedCancellation.cancellation.intentPersistedBeforeMutation = false;
  expectInvalid(noIntent, "cancel intent must persist before mutation");

  const timeout = cloneContract();
  timeout.fixtures.concurrentIsolatedCancellation.cancellation.timeoutAloneProvesTermination = true;
  expectInvalid(timeout, "timeout alone never proves termination");

  const retry = cloneContract();
  retry.fixtures.concurrentIsolatedCancellation.cancellation.uncertainResultAutomaticallyRetried = true;
  expectInvalid(retry, "uncertain result cannot be retried automatically");
});

test("evidence is imported before resource removal and incomplete export is not complete delivery", () => {
  const incomplete = cloneContract();
  incomplete.fixtures.crashDuringExportOutcomeUncertain.evidenceExports[0].acceptedAsCompleteDelivery = true;
  expectInvalid(incomplete, "incomplete evidence cannot be accepted as complete delivery");

  const notRecorded = cloneContract();
  notRecorded.fixtures.crashDuringExportOutcomeUncertain.evidenceExports[0].lossOrIncompleteRecorded = false;
  expectInvalid(notRecorded, "loss/incompleteness must be recorded");

  const notImported = cloneContract();
  notImported.fixtures.concurrentIsolatedCancellation.evidenceExports[0].importedBeforeResourceRemoval = false;
  expectInvalid(notImported, "evidence must be imported before source resource removal");
});

test("orphan reconciliation consults actual state and never removes foreign resources or locks blindly", () => {
  const foreign = cloneContract();
  foreign.fixtures.crashDuringExportOutcomeUncertain.orphanReconciliation.foreignResourcesRemoved = true;
  expectInvalid(foreign, "foreign resources cannot be removed");

  const blind = cloneContract();
  blind.fixtures.crashDuringExportOutcomeUncertain.orphanReconciliation.blindLockDeletion = true;
  expectInvalid(blind, "blind lock deletion is forbidden");

  const replay = cloneContract();
  replay.fixtures.crashDuringExportOutcomeUncertain.orphanReconciliation.uncertainMutationReplayed = true;
  expectInvalid(replay, "uncertain mutation cannot be replayed");
});

test("cleanup removes only confirmed owned eligible resources without leases or retained artifacts", () => {
  const leased = cloneContract();
  leased.fixtures.concurrentIsolatedCancellation.cleanupDecisions[0].leaseActive = true;
  expectInvalid(leased, "removal forbidden while lease is active");

  const retained = cloneContract();
  retained.fixtures.concurrentIsolatedCancellation.cleanupDecisions[0].retainedArtifact = true;
  expectInvalid(retained, "retained artifact resource");

  const foreign = cloneContract();
  foreign.fixtures.concurrentIsolatedCancellation.cleanupDecisions[3].remove = true;
  expectInvalid(foreign, "removal requires confirmed ownership");

  const beforeImport = cloneContract();
  beforeImport.fixtures.concurrentIsolatedCancellation.evidenceExports[0].state = "pending";
  expectInvalid(beforeImport, "source resource cannot be removed before durable evidence import");
});

test("global prune and daemon stop are always forbidden", () => {
  const prune = cloneContract();
  prune.fixtures.concurrentIsolatedCancellation.cleanupDecisions[0].usesGlobalPrune = true;
  expectInvalid(prune, "global prune is forbidden");

  const daemon = cloneContract();
  daemon.fixtures.concurrentIsolatedCancellation.cleanupDecisions[0].stopsDaemon = true;
  expectInvalid(daemon, "daemon stop is forbidden");
});

test("composition with REV-004/007/009/012 remains explicit and malformed fixtures fail closed", () => {
  const missing = cloneContract();
  missing.composition.rev012 = [];
  expectInvalid(missing, "composition.rev012 must be explicit");

  const malformed = cloneContract();
  malformed.fixtures.concurrentIsolatedCancellation = null;
  expectInvalid(malformed, "fixture object missing");
});

test("assessment states contract-only accounting and verification boundaries", () => {
  expect(assessment).toContain("não** implementa runtime de containers");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain("timeout sozinho não prova término");
  expect(assessment).toContain("nunca prune global nem stop do daemon");
  expect(assessment).toContain("Sem ambiente representativo, a capacidade permanece bloqueada");
});
