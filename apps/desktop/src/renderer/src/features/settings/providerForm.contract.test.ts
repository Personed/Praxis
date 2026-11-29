import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectThinkingPreset,
  keyValueRowsToRecord,
  parsePositiveInteger,
} from "./provider-form-mapping";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("provider form shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/provider-form.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      let actual: unknown;
      if (testCase.operation === "rows") {
        actual =
          keyValueRowsToRecord(input.rows as Parameters<typeof keyValueRowsToRecord>[0]) ?? null;
      } else if (testCase.operation === "positive-int") {
        actual = parsePositiveInteger(input.value as string | undefined) ?? null;
      } else {
        actual = detectThinkingPreset(
          (input.map ?? undefined) as Parameters<typeof detectThinkingPreset>[0],
        );
      }
      expect(actual).toEqual(testCase.expected);
    });
  }
});
