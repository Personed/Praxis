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
  for (const field of fields) {
    if (!(field in value)) fail(errors, `${label}.${field}: missing`);
  }
  if (fields.includes("schemaVersion") && value.schemaVersion !== 1)
    fail(errors, `${label}.schemaVersion: must be 1`);
  return true;
}

function requireEnum(errors, label, value, allowed) {
  if (!allowed.includes(value)) fail(errors, `${label}: invalid value ${JSON.stringify(value)}`);
}

function timestampOrder(errors, label, before, after) {
  if (typeof before !== "string" || typeof after !== "string") return;
  if (Date.parse(before) > Date.parse(after)) fail(errors, `${label}: timestamps out of order`);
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

function transitionKey(transition) {
  return `${transition.from}->${transition.to}`;
}

function validateLifecycle(errors, fixtureName, fixture, contract) {
  const run = fixture.reviewRun;
  const lifecycle = contract.lifecycle;
  const states = lifecycle.executionStates;
  requireEnum(errors, `${fixtureName}.reviewRun.executionStatus`, run.executionStatus, states);

  const allowed = new Set((lifecycle.transitions ?? []).map(transitionKey));
  const terminal = new Set(lifecycle.terminalStates ?? []);
  let current;
  let previousAt;
  let terminalSeen = false;
  for (const [index, event] of (fixture.lifecycleEvents ?? []).entries()) {
    const label = `${fixtureName}.lifecycleEvents[${index}]`;
    if (!event || typeof event !== "object") {
      fail(errors, `${label}: object missing`);
      continue;
    }
    const key = transitionKey(event);
    if (!allowed.has(key)) fail(errors, `${label}: transition ${key} is not allowed`);
    if (terminalSeen) fail(errors, `${label}: terminal state has no outgoing transition`);
    if (current === undefined && event.from !== "queued")
      fail(errors, `${label}: lifecycle must start from queued`);
    if (current !== undefined && event.from !== current)
      fail(errors, `${label}: transition does not continue the recorded state`);
    if (previousAt) timestampOrder(errors, label, previousAt, event.at);
    previousAt = event.at;
    current = event.to;
    if (terminal.has(event.to)) terminalSeen = true;
  }
  if ((fixture.lifecycleEvents ?? []).length === 0)
    fail(errors, `${fixtureName}: lifecycleEvents missing`);
  if (current !== run.executionStatus)
    fail(errors, `${fixtureName}: final lifecycle state does not match reviewRun.executionStatus`);
}

function validateAttempts(errors, fixtureName, fixture, contract) {
  const entity = contract.entities.reviewAttempt;
  const runId = fixture.reviewRun.runId;
  const attempts = Array.isArray(fixture.attempts) ? fixture.attempts : [];
  const byId = new Map();
  const sequences = new Set();
  for (const [index, attempt] of attempts.entries()) {
    const label = `${fixtureName}.attempts[${index}]`;
    if (!requireFields(errors, label, attempt, entity.required)) continue;
    requireEnum(errors, `${label}.state`, attempt.state, entity.states);
    if (attempt.runId !== runId) fail(errors, `${label}.runId: does not match reviewRun`);
    if (!Number.isSafeInteger(attempt.sequence) || attempt.sequence < 1)
      fail(errors, `${label}.sequence: must be a positive integer`);
    if (sequences.has(attempt.sequence)) fail(errors, `${label}.sequence: duplicate`);
    sequences.add(attempt.sequence);
    if (byId.has(attempt.attemptId)) fail(errors, `${label}.attemptId: duplicate`);
    byId.set(attempt.attemptId, attempt);
    timestampOrder(errors, label, attempt.startedAt, attempt.endedAt);
  }
  for (const [index, attempt] of attempts.entries()) {
    if (!attempt?.retryOfAttemptId) continue;
    const target = byId.get(attempt.retryOfAttemptId);
    const label = `${fixtureName}.attempts[${index}]`;
    if (!target) fail(errors, `${label}.retryOfAttemptId: target missing`);
    else if (target.sequence >= attempt.sequence)
      fail(errors, `${label}.retryOfAttemptId: retry must have a later sequence`);
    if (target?.attemptId === attempt.attemptId)
      fail(errors, `${label}.retryOfAttemptId: retry must use a new attemptId`);
  }
  return byId;
}

function commandSignature(command) {
  return JSON.stringify([
    command.runId,
    command.sessionScope,
    command.tool,
    command.argumentsHash,
    command.intentHash,
    command.cwd,
  ]);
}

function validateCommands(errors, fixtureName, fixture, contract, attemptsById) {
  const entity = contract.entities.reviewCommand;
  const run = fixture.reviewRun;
  const commands = Array.isArray(fixture.commands) ? fixture.commands : [];
  const byId = new Map();
  const signatures = new Map();
  for (const [index, command] of commands.entries()) {
    const label = `${fixtureName}.commands[${index}]`;
    if (!requireFields(errors, label, command, entity.required)) continue;
    requireEnum(errors, `${label}.resultState`, command.resultState, entity.resultStates);
    if (command.runId !== run.runId) fail(errors, `${label}.runId: does not match reviewRun`);
    if (command.sessionScope !== run.childSessionId)
      fail(errors, `${label}.sessionScope: cross-session or outside child run scope`);
    if (!attemptsById.has(command.attemptId))
      fail(errors, `${label}.attemptId: referenced attempt missing`);
    for (const field of ["commandId", "argumentsHash", "intentHash", "cwd"]) {
      if (typeof command[field] !== "string" || command[field].length === 0)
        fail(errors, `${label}.${field}: must be a non-empty string`);
    }

    const signature = commandSignature(command);
    if (signatures.has(command.commandId) && signatures.get(command.commandId) !== signature)
      fail(errors, `${label}.commandId: reused with different origin, arguments or scope`);
    signatures.set(command.commandId, signature);
    if (byId.has(command.commandId) && commandSignature(byId.get(command.commandId)) !== signature)
      fail(errors, `${label}.commandId: incompatible reuse`);
    byId.set(command.commandId, command);

    timestampOrder(errors, label, command.intendedAt, command.dispatchedAt);
    timestampOrder(errors, label, command.dispatchedAt, command.settledAt);
    const uncertain = command.resultState === "uncertain" || command.resultState === "pending";
    if (uncertain) {
      if (command.settledAt !== undefined || command.exitCode !== undefined)
        fail(errors, `${label}: uncertain intent cannot have settlement or exit code`);
      if (command.automaticReplayAllowed !== false)
        fail(errors, `${label}: uncertain intent must not be replayed automatically`);
    }
    if (command.resultState === "observed_success" || command.resultState === "observed_failed") {
      if (typeof command.dispatchedAt !== "string")
        fail(errors, `${label}.dispatchedAt: observed result requires dispatch record`);
      if (typeof command.settledAt !== "string")
        fail(errors, `${label}.settledAt: observed result requires settlement record`);
    }
  }
  return byId;
}

function validateArtifacts(errors, fixtureName, fixture, contract, attemptsById) {
  const entity = contract.entities.artifactRef;
  const run = fixture.reviewRun;
  const runId = run.runId;
  const artifacts = Array.isArray(fixture.artifacts) ? fixture.artifacts : [];
  const byId = new Map();
  for (const [index, artifact] of artifacts.entries()) {
    const label = `${fixtureName}.artifacts[${index}]`;
    if (!requireFields(errors, label, artifact, entity.required)) continue;
    requireEnum(errors, `${label}.completeness`, artifact.completeness, entity.completenessValues);
    if (artifact.runId !== runId) fail(errors, `${label}.runId: does not match reviewRun`);
    if (artifact.sourceSnapshotId !== run.sourceSnapshotId)
      fail(errors, `${label}.sourceSnapshotId: artifact must carry the run source version`);
    if (!attemptsById.has(artifact.attemptId))
      fail(errors, `${label}.attemptId: referenced attempt missing`);
    if (!Number.isSafeInteger(artifact.sizeBytes) || artifact.sizeBytes < 0)
      fail(errors, `${label}.sizeBytes: must be a non-negative integer`);
    if (!safeStorageKey(artifact.storageKey))
      fail(errors, `${label}.storageKey: must be host-controlled and contained`);
    if (/^0{64}$/.test(artifact.sha256 ?? ""))
      fail(
        errors,
        `${label}.sha256: all-zero placeholder is forbidden; use explicit unmeasured marker`,
      );
    if (
      artifact.sha256 !== "unmeasured-contract-placeholder" &&
      !/^[0-9a-f]{64}$/.test(artifact.sha256 ?? "")
    )
      fail(errors, `${label}.sha256: must be lowercase hex or explicit unmeasured marker`);
    if (byId.has(artifact.artifactId)) fail(errors, `${label}.artifactId: duplicate`);
    byId.set(artifact.artifactId, artifact);
  }
  return byId;
}

function validateTests(
  errors,
  fixtureName,
  fixture,
  contract,
  attemptsById,
  commandsById,
  artifactsById,
) {
  const entity = contract.entities.reviewTest;
  const runId = fixture.reviewRun.runId;
  const tests = Array.isArray(fixture.tests) ? fixture.tests : [];
  const byId = new Map();
  for (const [index, test] of tests.entries()) {
    const label = `${fixtureName}.tests[${index}]`;
    if (!requireFields(errors, label, test, entity.required)) continue;
    requireEnum(errors, `${label}.status`, test.status, entity.statuses);
    if (test.runId !== runId) fail(errors, `${label}.runId: does not match reviewRun`);
    if (!attemptsById.has(test.attemptId)) fail(errors, `${label}.attemptId: missing`);
    if (!commandsById.has(test.commandId)) fail(errors, `${label}.commandId: missing`);
    if (!Array.isArray(test.criterionIds)) fail(errors, `${label}.criterionIds: must be an array`);
    if (!Array.isArray(test.artifactIds)) fail(errors, `${label}.artifactIds: must be an array`);
    for (const artifactId of test.artifactIds ?? []) {
      if (!artifactsById.has(artifactId))
        fail(errors, `${label}.artifactIds: ${artifactId} missing`);
    }
    timestampOrder(errors, label, test.startedAt, test.endedAt);
    if (byId.has(test.testId)) fail(errors, `${label}.testId: duplicate`);
    byId.set(test.testId, test);
  }
  return byId;
}

function validateFindings(errors, fixtureName, fixture, contract, testsById, artifactsById) {
  const entity = contract.entities.reviewFinding;
  const run = fixture.reviewRun;
  const findings = Array.isArray(fixture.findings) ? fixture.findings : [];
  let confirmedCount = 0;
  for (const [index, finding] of findings.entries()) {
    const label = `${fixtureName}.findings[${index}]`;
    if (!requireFields(errors, label, finding, entity.required)) continue;
    requireEnum(errors, `${label}.severity`, finding.severity, entity.severities);
    requireEnum(errors, `${label}.confidence`, finding.confidence, entity.confidences);
    requireEnum(
      errors,
      `${label}.introducedByChange`,
      finding.introducedByChange,
      entity.introducedByChangeValues,
    );
    if (finding.runId !== run.runId) fail(errors, `${label}.runId: does not match reviewRun`);
    if (finding.sourceSnapshotId !== run.sourceSnapshotId)
      fail(errors, `${label}.sourceSnapshotId: finding must carry the run source version`);
    if (!Array.isArray(finding.locations) || finding.locations.length === 0)
      fail(errors, `${label}.locations: at least one location required`);
    if (!Array.isArray(finding.reproductionTestIds))
      fail(errors, `${label}.reproductionTestIds: must be an array`);
    if (!Array.isArray(finding.evidenceArtifactIds))
      fail(errors, `${label}.evidenceArtifactIds: must be an array`);
    for (const testId of finding.reproductionTestIds ?? []) {
      if (!testsById.has(testId)) fail(errors, `${label}.reproductionTestIds: ${testId} missing`);
    }
    for (const artifactId of finding.evidenceArtifactIds ?? []) {
      if (!artifactsById.has(artifactId))
        fail(errors, `${label}.evidenceArtifactIds: ${artifactId} missing`);
    }
    if (finding.confidence === "confirmed") {
      confirmedCount += 1;
      if ((finding.reproductionTestIds ?? []).length === 0)
        fail(errors, `${label}: confirmed finding requires a referenced reproduction test`);
    }
  }
  if (run.reviewVerdict === "defects_confirmed" && confirmedCount === 0)
    fail(errors, `${fixtureName}: defects_confirmed requires at least one confirmed finding`);
  if (confirmedCount > 0 && run.reviewVerdict !== "defects_confirmed")
    fail(errors, `${fixtureName}: confirmed finding contradicts reviewVerdict`);
  return confirmedCount;
}

function validatePatches(errors, fixtureName, fixture, contract) {
  const entity = contract.entities.patchRef;
  const run = fixture.reviewRun;
  const patches = Array.isArray(fixture.patches) ? fixture.patches : [];
  const byId = new Map();
  for (const [index, patch] of patches.entries()) {
    const label = `${fixtureName}.patches[${index}]`;
    if (!requireFields(errors, label, patch, entity.required)) continue;
    requireEnum(errors, `${label}.status`, patch.status, entity.statuses);
    if (patch.runId !== run.runId) fail(errors, `${label}.runId: does not match reviewRun`);
    if (patch.baseSnapshotId !== run.sourceSnapshotId)
      fail(errors, `${label}.baseSnapshotId: patch must carry the run source version`);
    for (const field of ["patchId", "resultSnapshotId", "preconditionHash"]) {
      if (typeof patch[field] !== "string" || patch[field].length === 0)
        fail(errors, `${label}.${field}: must be a non-empty string`);
    }
    if (byId.has(patch.patchId)) fail(errors, `${label}.patchId: duplicate`);
    byId.set(patch.patchId, patch);
  }
  if (run.patchStatus === "not_requested" && patches.length > 0)
    fail(errors, `${fixtureName}: patch references contradict patchStatus not_requested`);
  if (run.patchStatus !== "not_requested" && patches.length === 0)
    fail(errors, `${fixtureName}: requested patch status requires a patch reference`);
}

function validateDimensionConsistency(errors, fixtureName, fixture, testsById) {
  const run = fixture.reviewRun;
  const tests = [...testsById.values()];
  const statuses = tests.map((test) => test.status);
  if (run.testVerdict === "passed") {
    if (tests.length === 0)
      fail(errors, `${fixtureName}: zero tests cannot produce passed verdict`);
    if (!statuses.includes("passed"))
      fail(errors, `${fixtureName}: passed verdict requires at least one passed test`);
    if (
      statuses.some((status) => ["failed", "infrastructure_failed", "incomplete"].includes(status))
    )
      fail(errors, `${fixtureName}: failed or incomplete tests cannot produce passed verdict`);
  }
  if (tests.length === 0 && ["passed", "failed"].includes(run.testVerdict))
    fail(errors, `${fixtureName}: zero tests cannot support ${run.testVerdict}`);
  if (
    tests.length > 0 &&
    statuses.every((status) => ["skipped", "ignored"].includes(status)) &&
    run.testVerdict === "passed"
  )
    fail(errors, `${fixtureName}: skipped-only tests cannot produce passed verdict`);
  const infrastructureOnly =
    statuses.length > 0 &&
    statuses.every((status) =>
      ["infrastructure_failed", "blocked", "interrupted", "incomplete"].includes(status),
    );
  if (infrastructureOnly && run.testVerdict === "failed")
    fail(
      errors,
      `${fixtureName}: infrastructure failure must remain distinct from product failure`,
    );
  if (
    run.executionStatus === "completed" &&
    run.coverageStatus === "complete" &&
    tests.length === 0
  )
    fail(errors, `${fixtureName}: complete coverage cannot be recorded with zero tests`);
  if (run.evidenceStatus === "complete" && (fixture.artifacts ?? []).length === 0)
    fail(errors, `${fixtureName}: complete evidence requires at least one artifact reference`);
  if (
    run.evidenceStatus === "complete" &&
    (fixture.artifacts ?? []).some((artifact) => artifact.completeness !== "complete")
  )
    fail(errors, `${fixtureName}: complete evidence cannot contain partial or missing artifacts`);
}

export function validateLedgerFixture(fixtureName, fixture, contract, errors = []) {
  if (!fixture || typeof fixture !== "object") {
    fail(errors, `${fixtureName}: fixture missing`);
    return errors;
  }
  if (
    !requireFields(
      errors,
      `${fixtureName}.reviewRun`,
      fixture.reviewRun,
      contract.entities.reviewRun.required,
    )
  )
    return errors;
  const run = fixture.reviewRun;
  if (run.modelSelection?.fallback !== "forbidden")
    fail(
      errors,
      `${fixtureName}.reviewRun.modelSelection.fallback: fallback ownership is forbidden`,
    );
  for (const field of [
    "reviewVerdict",
    "coverageStatus",
    "testVerdict",
    "evidenceStatus",
    "patchStatus",
  ]) {
    requireEnum(
      errors,
      `${fixtureName}.reviewRun.${field}`,
      run[field],
      contract.dimensions[field],
    );
  }
  validateLifecycle(errors, fixtureName, fixture, contract);
  const attemptsById = validateAttempts(errors, fixtureName, fixture, contract);
  const commandsById = validateCommands(errors, fixtureName, fixture, contract, attemptsById);
  const artifactsById = validateArtifacts(errors, fixtureName, fixture, contract, attemptsById);
  const testsById = validateTests(
    errors,
    fixtureName,
    fixture,
    contract,
    attemptsById,
    commandsById,
    artifactsById,
  );
  validateFindings(errors, fixtureName, fixture, contract, testsById, artifactsById);
  validatePatches(errors, fixtureName, fixture, contract);
  validateDimensionConsistency(errors, fixtureName, fixture, testsById);
  return errors;
}

export function validateRev007LedgerContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production ledger"))
    fail(errors, "scope must explicitly deny production ledger implementation or execution proof");
  const lifecycle = document?.lifecycle;
  if (!Array.isArray(lifecycle?.executionStates) || lifecycle.executionStates.length === 0)
    fail(errors, "lifecycle.executionStates missing");
  if (!Array.isArray(lifecycle?.transitions) || lifecycle.transitions.length === 0)
    fail(errors, "lifecycle.transitions missing");
  const states = new Set(lifecycle?.executionStates ?? []);
  const transitionKeys = new Set();
  for (const [index, transition] of lifecycle?.transitions?.entries() ?? []) {
    const label = `lifecycle.transitions[${index}]`;
    if (!states.has(transition.from) || !states.has(transition.to))
      fail(errors, `${label}: endpoint is not a declared execution state`);
    const key = transitionKey(transition);
    if (transitionKeys.has(key)) fail(errors, `${label}: duplicate transition`);
    transitionKeys.add(key);
  }
  for (const terminalState of lifecycle?.terminalStates ?? []) {
    if (!states.has(terminalState)) fail(errors, `terminal state ${terminalState} is undeclared`);
  }
  if (typeof document?.durability?.journalModel !== "string")
    fail(errors, "durability.journalModel missing");
  if (!Array.isArray(document?.durability?.transactionalBoundaries))
    fail(errors, "durability.transactionalBoundaries missing");
  if (!Array.isArray(document?.durability?.crashRecovery))
    fail(errors, "durability.crashRecovery missing");
  for (const field of ["schemaVersion", "runId"]) {
    if (!document?.provenance?.requiredOnEveryRow?.includes(field))
      fail(errors, `provenance.requiredOnEveryRow must include ${field}`);
  }
  if (!document?.provenance?.requiredOnExecutionRows?.includes("attemptId"))
    fail(errors, "provenance.requiredOnExecutionRows must include attemptId");
  if (
    !Array.isArray(document?.pagination?.requirements) ||
    document.pagination.requirements.length === 0
  )
    fail(errors, "pagination.requirements missing");
  for (const key of [
    "zeroTestsIsNotPassed",
    "skippedOnlyIsNotPassed",
    "infrastructureFailureIsDistinctFromProductFailure",
    "environmentLimitationsAreNotProjectDefects",
    "uncertainIntentIsNotReplayedAutomatically",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  for (const name of [
    "reviewRun",
    "reviewAttempt",
    "reviewCommand",
    "reviewTest",
    "reviewFinding",
    "artifactRef",
    "patchRef",
  ]) {
    if (
      !Array.isArray(document?.entities?.[name]?.required) ||
      document.entities[name].required.length === 0
    )
      fail(errors, `entities.${name}.required missing`);
  }
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateLedgerFixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const journalInput = process.argv[3];
  if (!input) {
    console.error("usage: node validate-rev007-ledger-contract.mjs CONTRACT.json [JOURNAL.json]");
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = journalInput
    ? (() => {
        const errors = validateLedgerFixture(
          journalInput,
          JSON.parse(readFileSync(journalInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev007LedgerContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
