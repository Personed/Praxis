import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { effectiveBuildStatus, normalizePlan } from "./planState";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("plan state shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/plan-state.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      const actual =
        testCase.operation === "normalize"
          ? normalizePlan(input.plan as Parameters<typeof normalizePlan>[0])
          : effectiveBuildStatus(
              input.plan as Parameters<typeof effectiveBuildStatus>[0],
              input.sessionWorking as boolean,
            );
      expect(actual).toEqual(testCase.expected);
    });
  }
});
