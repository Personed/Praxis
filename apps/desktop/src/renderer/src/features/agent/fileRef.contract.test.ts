import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fileRefCore, looksLikeFileRef } from "./FileRefChip";

type Fixture = {
  version: number;
  cases: { name: string; input: string; core: string; looks: boolean }[];
};

describe("file ref shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, "../../../../../ui-contracts/agent/file-ref.cases.json"), "utf8"),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(fileRefCore(testCase.input)).toBe(testCase.core);
      expect(looksLikeFileRef(testCase.input)).toBe(testCase.looks);
    });
  }
});
