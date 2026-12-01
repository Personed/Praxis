import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-automations-core/tests/fixtures/automation-publication-bridge.json";
import { translatePublicationBatch } from "./automation-publication-bridge";

describe("automation publication bridge fixtures", () => {
  it("plans every shared publication fixture exactly", () => {
    for (const testCase of fixture.cases) {
      expect(translatePublicationBatch(testCase.context, testCase.input), testCase.name).toEqual(
        testCase.expected,
      );
    }
  });

  it("rejects malformed shared fixtures with the same error codes", () => {
    for (const testCase of fixture.invalidCases) {
      expect(
        () => translatePublicationBatch(testCase.context, testCase.input),
        testCase.name,
      ).toThrow(testCase.error);
    }
  });
});
