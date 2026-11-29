import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeAgentError } from "./agentErrors";

type Fixture = {
  cases: { name: string; input: { value: unknown; locale: string | null }; expected: string }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../../../ui-contracts/agent/agent-errors.cases.json"), "utf8"),
) as Fixture;

describe("agent error shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(8));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(describeAgentError(testCase.input.value, testCase.input.locale)).toBe(
        testCase.expected,
      );
    });
  }
});
