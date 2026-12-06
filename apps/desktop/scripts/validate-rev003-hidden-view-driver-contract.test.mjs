import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { validateRev003HiddenViewDriverContract } from "./validate-rev003-hidden-view-driver-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL(
      "../../../docs/super-reviewer/rev003-hidden-view-driver-contract.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test("driver contract is valid and remains design-only", () => {
  expect(validateRev003HiddenViewDriverContract(contract)).toEqual({ valid: true, errors: [] });
});

test("driver contract cannot omit factual confirmation or inflate claims", () => {
  const copy = structuredClone(contract);
  copy.factualConfirmation.unconfirmedScenarioNeverValidates = false;
  copy.claims.rev003Homologated = true;
  const result = validateRev003HiddenViewDriverContract(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("unconfirmedScenarioNeverValidates");
  expect(result.errors.join("\n")).toContain("rev003Homologated");
});

test("driver contract requires exact factual confirmation capture-event schema", () => {
  const copy = structuredClone(contract);
  copy.stateMechanisms.window_minimized.control = "assume_window_minimized";
  copy.captureEventConfirmation.requiredFields =
    copy.captureEventConfirmation.requiredFields.filter((field) => field !== "captureSessionId");
  copy.captureEventConfirmation.identityCorrelationRequired = false;
  const result = validateRev003HiddenViewDriverContract(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("window_minimized.control");
  expect(result.errors.join("\n")).toContain("captureSessionId");
  expect(result.errors.join("\n")).toContain("identityCorrelationRequired");
});
