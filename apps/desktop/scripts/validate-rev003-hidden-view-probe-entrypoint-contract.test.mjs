import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateRev003HiddenViewProbeEntrypointContract } from "./validate-rev003-hidden-view-probe-entrypoint-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL(
      "../../../docs/super-reviewer/rev003-hidden-view-probe-entrypoint-contract.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const copy = () => JSON.parse(JSON.stringify(contract));

describe("validateRev003HiddenViewProbeEntrypointContract", () => {
  it("accepts the implemented probe-only entrypoint contract", () => {
    expect(validateRev003HiddenViewProbeEntrypointContract(contract)).toEqual({
      valid: true,
      errors: [],
    });
  });

  it("rejects checkout-only packaging dependencies", () => {
    const value = copy();
    value.packaging.developmentCheckoutOnlyDependencyForbidden = false;
    const result = validateRev003HiddenViewProbeEntrypointContract(value);
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain("developmentCheckoutOnlyDependencyForbidden");
  });

  it("rejects fabricated or non-ledger review provenance", () => {
    const value = copy();
    value.provenance.directSqlFabricationForbidden = false;
    value.provenance.randomOrPlaceholderIdsForbidden = false;
    value.provenance.reviewRunAdmittedThroughReviewLedgerStore = false;
    const result = validateRev003HiddenViewProbeEntrypointContract(value);
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain("directSqlFabricationForbidden");
    expect(result.errors.join("\n")).toContain("randomOrPlaceholderIdsForbidden");
    expect(result.errors.join("\n")).toContain("reviewRunAdmittedThroughReviewLedgerStore");
  });

  it("rejects non-terminal writes, inflated claims and weakened tripartition", () => {
    const value = copy();
    value.outcomeMapping.resultWrittenOnlyAfterTerminalOutcome = false;
    value.outcomeMapping.infrastructureInconclusiveNeverCountsAsProof = false;
    value.claims.hiddenViewHomologated = true;
    value.executionComposition.requiredStates = value.executionComposition.requiredStates.slice(1);
    const result = validateRev003HiddenViewProbeEntrypointContract(value);
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain("resultWrittenOnlyAfterTerminalOutcome");
    expect(result.errors.join("\n")).toContain("infrastructureInconclusiveNeverCountsAsProof");
    expect(result.errors.join("\n")).toContain("claims.hiddenViewHomologated");
    expect(result.errors.join("\n")).toContain("requiredStates");
  });
  it("rejects user-selection imitation and snapshot identity-only provenance", () => {
    const value = copy();
    value.provenance.probeControlledModelOriginCategory = "origin-session-user-selection";
    value.provenance.originSessionUserSelectionImitationForbidden = false;
    value.provenance.snapshotIdConsistencyAloneInsufficient = false;
    value.provenance.snapshotCanonicalArtifactValidationRequiredBeforeAdmission = false;
    const result = validateRev003HiddenViewProbeEntrypointContract(value);
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain("probeControlledModelOriginCategory");
    expect(result.errors.join("\n")).toContain("originSessionUserSelectionImitationForbidden");
    expect(result.errors.join("\n")).toContain("snapshotIdConsistencyAloneInsufficient");
    expect(result.errors.join("\n")).toContain(
      "snapshotCanonicalArtifactValidationRequiredBeforeAdmission",
    );
  });
});
