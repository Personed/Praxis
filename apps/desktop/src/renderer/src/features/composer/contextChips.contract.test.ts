import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildContextChips,
  contextChipFor,
  formatFileLineRange,
} from "../../../../shared/context-chips";
import type { ContextItem } from "../../../../shared/contracts";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: never; expected: unknown }[];
};

describe("context chips shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/composer/context-chips.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "line-range") {
        const input = testCase.input as { range?: { fromLine?: number; toLine?: number } | null };
        expect(formatFileLineRange(input.range ?? undefined) ?? null).toBe(testCase.expected);
      } else if (testCase.operation === "chip") {
        const input = testCase.input as { item: ContextItem };
        expect(contextChipFor(input.item) ?? null).toEqual(testCase.expected);
      } else {
        const input = testCase.input as { items: ContextItem[] };
        expect(buildContextChips(input.items)).toEqual(testCase.expected);
      }
    });
  }
});
