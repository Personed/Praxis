import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-automations-core/tests/fixtures/automation-ownership-handoff.json";
import { translateOwnershipHandoff } from "./automation-ownership-handoff";

describe("automation ownership handoff fixtures", () => {
  it("plans every shared ownership lifecycle fixture exactly", () => {
    for (const testCase of fixture.cases) {
      expect(translateOwnershipHandoff(testCase.context, testCase.input), testCase.name).toEqual(
        testCase.expected,
      );
    }
  });

  it("rejects malformed shared fixtures with the same error codes", () => {
    for (const testCase of fixture.invalidCases) {
      expect(
        () => translateOwnershipHandoff(testCase.context, testCase.input),
        testCase.name,
      ).toThrow(testCase.error);
    }
  });
});
