import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-automations-core/tests/fixtures/runtime-orchestrator.json";
import { translateRuntimeInput } from "./runtime-orchestrator-contract";

describe("runtime orchestrator contract fixtures", () => {
  it("translates every shared fixture exactly", () => {
    for (const testCase of fixture.cases) {
      expect(translateRuntimeInput(testCase.lease, testCase.input), testCase.name).toEqual(
        testCase.expected,
      );
    }
  });

  it("rejects malformed shared fixtures with the same error codes", () => {
    for (const testCase of fixture.invalidCases) {
      expect(() => translateRuntimeInput(testCase.lease, testCase.input), testCase.name).toThrow(
        testCase.error,
      );
    }
  });
});
