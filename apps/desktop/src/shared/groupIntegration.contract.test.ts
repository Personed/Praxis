import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isGroupIntegrationPreview, isGroupIntegrationRecord } from "./group-work-state";

type Fixture = {
  cases: { name: string; operation: string; input: { value: unknown }; expected: boolean }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/group-integration.cases.json"), "utf8"),
) as Fixture;

describe("group integration validation shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(39));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(
        testCase.operation === "preview"
          ? isGroupIntegrationPreview(testCase.input.value)
          : isGroupIntegrationRecord(testCase.input.value),
      ).toBe(testCase.expected);
    });
  }
});
