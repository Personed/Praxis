import { readFileSync } from "node:fs";

function fail(errors, message) {
  errors.push(message);
}

function requireFields(errors, name, object, fields) {
  if (!object || typeof object !== "object" || Array.isArray(object)) {
    fail(errors, `${name}: must be an object`);
    return false;
  }
  let valid = true;
  for (const field of fields) {
    if (!(field in object)) {
      fail(errors, `${name}.${field}: missing`);
      valid = false;
    }
  }
  return valid;
}

function requireTrue(errors, name, object, fields) {
  for (const field of fields)
    if (object[field] !== true) fail(errors, `${name}.${field}: must remain true`);
}

function requireFalse(errors, name, object, fields) {
  for (const field of fields)
    if (object[field] !== false) fail(errors, `${name}.${field}: must remain false`);
}

export function validateRev016Fixture(name, fixture, contract, errors = []) {
  for (const key of ["candidate", "platform", "evidence", "decision"])
    if (!fixture[key]) fail(errors, `${name}.${key}: missing`);

  const candidate = fixture.candidate;
  if (
    candidate &&
    requireFields(
      errors,
      `${name}.candidate`,
      candidate,
      contract.entities.packageCandidate.required,
    )
  ) {
    if (!/^[0-9a-f]{40}$/.test(candidate.praxisCommitSha ?? ""))
      fail(errors, `${name}.candidate.praxisCommitSha: must be exact`);
    for (const field of ["packageSha256", "kiriManifestDigest", "imageDigest"])
      if (!/^sha256:[0-9a-f]{64}$/.test(candidate[field] ?? ""))
        fail(errors, `${name}.candidate.${field}: must be an OCI sha256 digest`);
    requireFalse(errors, `${name}.candidate`, candidate, [
      "workflowPresenceUsedAsProof",
      "successFromOtherCommitUsedAsProof",
    ]);
  }

  const platform = fixture.platform;
  if (
    platform &&
    requireFields(
      errors,
      `${name}.platform`,
      platform,
      contract.entities.platformQualification.required,
    )
  ) {
    if (!contract.entities.platformQualification.states.includes(platform.state))
      fail(errors, `${name}.platform.state: unsupported state`);
    if (!["windows", "linux", "macos"].includes(platform.os))
      fail(errors, `${name}.platform.os: unsupported`);
    if (platform.selectedForRelease !== true)
      fail(errors, `${name}.platform.selectedForRelease: must be explicit`);
    if (platform.state === "qualified") {
      requireTrue(errors, `${name}.platform`, platform, [
        "verifiedInRealPackage",
        "nativeWebviewUsed",
        "untestedCapabilitiesExplicit",
        "supportClaimed",
      ]);
    } else if (platform.supportClaimed !== false)
      fail(
        errors,
        `${name}.platform.supportClaimed: blocked/not-tested combination cannot be supported`,
      );
    requireFalse(errors, `${name}.platform`, platform, [
      "chromiumRendererUsedAsProof",
      "mockedBridgeUsedAsProof",
      "terminalOpenedWithRequirementsPresent",
      "kiriWindowOpenedDuringPreparation",
    ]);
  }

  const evidence = fixture.evidence;
  if (
    evidence &&
    requireFields(
      errors,
      `${name}.evidence`,
      evidence,
      contract.entities.acceptanceEvidence.required,
    )
  ) {
    if (!Array.isArray(evidence.scenarioResults) || evidence.scenarioResults.length === 0)
      fail(errors, `${name}.evidence.scenarioResults: must be a non-empty list`);
    else {
      const requiredAreas = contract.entities.acceptanceEvidence.requiredScenarioAreas;
      for (const [index, item] of evidence.scenarioResults.entries()) {
        const label = `${name}.evidence.scenarioResults[${index}]`;
        if (!item?.area || !item?.outcome) fail(errors, `${label}: area and outcome are required`);
        if (item.executedInRealPackage !== true)
          fail(errors, `${label}.executedInRealPackage: must remain true`);
        if (item.environment !== "native_installed_package")
          fail(errors, `${label}.environment: must use the native installed package`);
        if (!Array.isArray(item.evidenceRefs) || item.evidenceRefs.length === 0)
          fail(errors, `${label}.evidenceRefs: must be a non-empty list`);
      }
      if (platform?.state === "qualified") {
        const areas = new Set(evidence.scenarioResults.map((item) => item.area));
        for (const area of requiredAreas)
          if (!areas.has(area)) fail(errors, `${name}.evidence.scenarioResults: missing ${area}`);
      }
    }
    requireTrue(errors, `${name}.evidence`, evidence, [
      "mocksDistinguished",
      "commandsRecorded",
      "exitCodesRecorded",
      "durationsRecorded",
      "sanitizedLogsRecorded",
      "visualEvidenceRecorded",
      "limitationsRecorded",
    ]);
  }

  const decision = fixture.decision;
  if (
    decision &&
    requireFields(errors, `${name}.decision`, decision, contract.entities.releaseDecision.required)
  ) {
    if (!Array.isArray(decision.reportArtifactRefs) || decision.reportArtifactRefs.length === 0)
      fail(errors, `${name}.decision.reportArtifactRefs: must be a non-empty list`);
    if (platform?.state === "qualified" && decision.reviewV1QualifiedIndependently !== true)
      fail(
        errors,
        `${name}.decision.reviewV1QualifiedIndependently: qualified revision must stand independently`,
      );
    if (platform?.state !== "qualified" && decision.reviewV1QualifiedIndependently !== false)
      fail(
        errors,
        `${name}.decision.reviewV1QualifiedIndependently: blocked/not-tested cannot qualify review`,
      );
    if (decision.correctionModeIncluded === true) {
      if (decision.correctionGateRequired !== true || decision.correctionGatePassed !== true)
        fail(errors, `${name}.decision: announced correction mode requires a passed REV-013 gate`);
    } else if (decision.correctionGateRequired !== false)
      fail(
        errors,
        `${name}.decision.correctionGateRequired: absent correction mode cannot require its gate`,
      );
    requireTrue(errors, `${name}.decision`, decision, ["supportMatrixOnlyVerified"]);
  }
  return errors;
}

export function validateRev016ReleaseGateContract(document) {
  const errors = [];
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    return { valid: false, errors: ["contract: must be an object"] };
  }
  if (document.id !== "rev016-release-gate")
    fail(errors, "contract.id: must be rev016-release-gate");
  if (document.status !== "contract_only_not_implemented")
    fail(errors, "contract.status: must remain contract_only_not_implemented");
  if (typeof document.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "contract.scope: must state no production implementation");
  for (const key of [
    "packageCandidate",
    "platformQualification",
    "acceptanceEvidence",
    "releaseDecision",
  ])
    if (!Array.isArray(document.entities?.[key]?.required))
      fail(errors, `contract.entities.${key}.required: must be a list`);
  if (
    !document.fixtures ||
    typeof document.fixtures !== "object" ||
    Array.isArray(document.fixtures)
  )
    fail(errors, "contract.fixtures: must be an object");
  else
    for (const [name, fixture] of Object.entries(document.fixtures))
      validateRev016Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (process.argv[1]?.endsWith("validate-rev016-release-gate-contract.mjs")) {
  const [contractPath, fixturePath] = process.argv.slice(2);
  if (!contractPath) {
    console.error(
      "usage: node validate-rev016-release-gate-contract.mjs CONTRACT.json [QUALIFICATION.json]",
    );
    process.exit(2);
  }
  const contract = JSON.parse(readFileSync(contractPath, "utf8"));
  let result;
  if (fixturePath) {
    const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
    const errors = validateRev016Fixture("input", fixture, contract);
    result = { valid: errors.length === 0, errors };
  } else result = validateRev016ReleaseGateContract(contract);
  console.log(JSON.stringify(result, null, 2));
  if (!result.valid) process.exit(1);
}
