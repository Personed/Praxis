import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { normalizeSearch } from "./ModelPicker";

type Fixture = { cases: Array<{ name: string; input: string; expected: string }> };

it("matches the shared search normalization fixture", () => {
  const fixture = JSON.parse(
    readFileSync("ui-contracts/agent/search-normalize.cases.json", "utf8"),
  ) as Fixture;
  for (const testCase of fixture.cases) {
    expect(normalizeSearch(testCase.input), testCase.name).toBe(testCase.expected);
  }
});
