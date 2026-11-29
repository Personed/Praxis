import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { memberLabels, memberLabelText } from "./memberLabels";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("member labels shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/member-labels.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      const actual =
        testCase.operation === "labels"
          ? Object.fromEntries(
              memberLabels(input.members as Parameters<typeof memberLabels>[0]).entries(),
            )
          : memberLabelText(input.label as Parameters<typeof memberLabelText>[0]);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
