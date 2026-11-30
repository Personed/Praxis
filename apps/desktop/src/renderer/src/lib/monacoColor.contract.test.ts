import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { toHexColor } from "./monaco";

type Fixture = {
  cases: Array<{ name: string; input: string; expected: string | null }>;
};

it("matches the shared Monaco color normalization fixture", () => {
  const fixture = JSON.parse(
    readFileSync("ui-contracts/agent/monaco-color.cases.json", "utf8"),
  ) as Fixture;

  expect(fixture.cases).toHaveLength(9);
  for (const testCase of fixture.cases) {
    expect(toHexColor(testCase.input) ?? null, testCase.name).toBe(testCase.expected);
  }
});
