import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-automations-core/tests/fixtures/automation-scheduler-tick.json";
import { translateSchedulerTick } from "./automation-scheduler-tick";

describe("automation scheduler tick fixtures", () => {
  it("plans every shared scheduler fixture exactly", () => {
    for (const testCase of fixture.cases) {
      expect(translateSchedulerTick(testCase.context, testCase.input), testCase.name).toEqual(
        testCase.expected,
      );
    }
  });

  it("rejects malformed shared fixtures with the same error codes", () => {
    for (const testCase of fixture.invalidCases) {
      expect(() => translateSchedulerTick(testCase.context, testCase.input), testCase.name).toThrow(
        testCase.error,
      );
    }
  });
});
