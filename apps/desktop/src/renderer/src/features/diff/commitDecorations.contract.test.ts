import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commitDecorations } from "./commitDecorationsModel";

type Fixture = {
  version: number;
  cases: { name: string; input: { refs: string[] }; expected: unknown }[];
};

describe("commit decorations shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/commit-decorations.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(commitDecorations(testCase.input.refs)).toEqual(testCase.expected);
    });
  }
});
