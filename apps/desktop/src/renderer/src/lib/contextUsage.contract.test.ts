import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { clampPercent, contextUsagePercent, formatUsagePercent } from "./contextUsage";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: never; expected: unknown }[];
};

describe("context usage shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../ui-contracts/agent/context-usage.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "percent") {
        const input = testCase.input as unknown as { usage: never };
        expect(contextUsagePercent(input.usage ?? undefined) ?? null).toBe(testCase.expected);
      } else if (testCase.operation === "format") {
        const input = testCase.input as unknown as { value: number | null };
        expect(formatUsagePercent(input.value)).toBe(testCase.expected);
      } else {
        const input = testCase.input as unknown as { value: number | null };
        expect(clampPercent(input.value)).toBe(testCase.expected);
      }
    });
  }
});
