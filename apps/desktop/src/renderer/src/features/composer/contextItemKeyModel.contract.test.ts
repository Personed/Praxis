import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ContextItem } from "../../../../shared/contracts";
import { contextItemKey } from "./contextItemKeyModel";

type ContextItemKeyFixture = {
  version: number;
  cases: {
    name: string;
    input: ContextItem;
    expected: string;
  }[];
};

describe("contextItemKey shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/composer/context-item-key.cases.json"),
      "utf8",
    ),
  ) as ContextItemKeyFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(contextItemKey(testCase.input)).toBe(testCase.expected);
    });
  }
});
