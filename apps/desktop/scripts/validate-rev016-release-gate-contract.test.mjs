import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev016ReleaseGateContract } from "./validate-rev016-release-gate-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev016-release-gate-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev016-release-gate-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev016ReleaseGateContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-016 structural fixtures are valid without claiming package qualification", () => {
  const result = validateRev016ReleaseGateContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
});

test("package identity is exact and other commits or workflow presence cannot approve", () => {
  const sha = cloneContract();
  sha.fixtures.linuxRevisionOnlyQualified.candidate.praxisCommitSha = "HEAD";
  expectInvalid(sha, "praxisCommitSha: must be exact");

  const digest = cloneContract();
  digest.fixtures.linuxRevisionOnlyQualified.candidate.packageSha256 = "latest";
  expectInvalid(digest, "packageSha256: must be an OCI sha256 digest");

  const other = cloneContract();
  other.fixtures.linuxRevisionOnlyQualified.candidate.successFromOtherCommitUsedAsProof = true;
  expectInvalid(other, "successFromOtherCommitUsedAsProof: must remain false");

  const workflow = cloneContract();
  workflow.fixtures.linuxRevisionOnlyQualified.candidate.workflowPresenceUsedAsProof = true;
  expectInvalid(workflow, "workflowPresenceUsedAsProof: must remain false");
});

test("only real selected packages can be supported", () => {
  const selected = cloneContract();
  selected.fixtures.linuxRevisionOnlyQualified.platform.selectedForRelease = false;
  expectInvalid(selected, "selectedForRelease: must be explicit");

  const packageReal = cloneContract();
  packageReal.fixtures.linuxRevisionOnlyQualified.platform.verifiedInRealPackage = false;
  expectInvalid(packageReal, "verifiedInRealPackage: must remain true");

  const webview = cloneContract();
  webview.fixtures.linuxRevisionOnlyQualified.platform.nativeWebviewUsed = false;
  expectInvalid(webview, "nativeWebviewUsed: must remain true");
});

test("browser renderer mocks and hidden technical preparation cannot prove qualification", () => {
  for (const [field, expected] of [
    ["chromiumRendererUsedAsProof", "chromiumRendererUsedAsProof: must remain false"],
    ["mockedBridgeUsedAsProof", "mockedBridgeUsedAsProof: must remain false"],
    [
      "terminalOpenedWithRequirementsPresent",
      "terminalOpenedWithRequirementsPresent: must remain false",
    ],
    ["kiriWindowOpenedDuringPreparation", "kiriWindowOpenedDuringPreparation: must remain false"],
  ]) {
    const invalid = cloneContract();
    invalid.fixtures.linuxRevisionOnlyQualified.platform[field] = true;
    expectInvalid(invalid, expected);
  }
});

test("blocked platform cannot claim support or review qualification", () => {
  const support = cloneContract();
  support.fixtures.windowsConditionalBlocked.platform.supportClaimed = true;
  expectInvalid(support, "blocked/not-tested combination cannot be supported");

  const review = cloneContract();
  review.fixtures.windowsConditionalBlocked.decision.reviewV1QualifiedIndependently = true;
  expectInvalid(review, "blocked/not-tested cannot qualify review");
});

test("qualified matrix requires the complete acceptance scenario coverage", () => {
  for (const area of contract.entities.acceptanceEvidence.requiredScenarioAreas) {
    const invalid = cloneContract();
    invalid.fixtures.linuxRevisionOnlyQualified.evidence.scenarioResults =
      invalid.fixtures.linuxRevisionOnlyQualified.evidence.scenarioResults.filter(
        (item) => item.area !== area,
      );
    expectInvalid(invalid, `missing ${area}`);
  }
});

test("acceptance scenarios must execute in the native installed package with evidence", () => {
  const mocked = cloneContract();
  mocked.fixtures.linuxRevisionOnlyQualified.evidence.scenarioResults[0].environment =
    "mocked_bridge";
  expectInvalid(mocked, "environment: must use the native installed package");

  const notReal = cloneContract();
  notReal.fixtures.linuxRevisionOnlyQualified.evidence.scenarioResults[0].executedInRealPackage = false;
  expectInvalid(notReal, "executedInRealPackage: must remain true");

  const evidence = cloneContract();
  evidence.fixtures.linuxRevisionOnlyQualified.evidence.scenarioResults[0].evidenceRefs = [];
  expectInvalid(evidence, "evidenceRefs: must be a non-empty list");
});

test("report records commands logs timing visuals limitations and mock separation", () => {
  for (const field of [
    "mocksDistinguished",
    "commandsRecorded",
    "exitCodesRecorded",
    "durationsRecorded",
    "sanitizedLogsRecorded",
    "visualEvidenceRecorded",
    "limitationsRecorded",
  ]) {
    const invalid = cloneContract();
    invalid.fixtures.linuxRevisionOnlyQualified.evidence[field] = false;
    expectInvalid(invalid, `${field}: must remain true`);
  }

  const refs = cloneContract();
  refs.fixtures.linuxRevisionOnlyQualified.decision.reportArtifactRefs = [];
  expectInvalid(refs, "reportArtifactRefs: must be a non-empty list");
});

test("correction gate is separate and required only when announced", () => {
  const missing = cloneContract();
  missing.fixtures.linuxRevisionOnlyQualified.decision.correctionModeIncluded = true;
  expectInvalid(missing, "announced correction mode requires a passed REV-013 gate");

  const passed = cloneContract();
  passed.fixtures.linuxRevisionOnlyQualified.decision.correctionModeIncluded = true;
  passed.fixtures.linuxRevisionOnlyQualified.decision.correctionGateRequired = true;
  passed.fixtures.linuxRevisionOnlyQualified.decision.correctionGatePassed = true;
  expect(validateRev016ReleaseGateContract(passed).valid).toBe(true);

  const wrong = cloneContract();
  wrong.fixtures.linuxRevisionOnlyQualified.decision.correctionGateRequired = true;
  expectInvalid(wrong, "absent correction mode cannot require its gate");
});

test("assessment preserves dependency composition and honest contract-only accounting", () => {
  expect(assessment).toContain("não** executa pacote Tauri");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain("REV-017");
  expect(assessment).toContain("Mocks ou este contrato não contam como homologação");
});
