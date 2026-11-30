import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { formatElapsed } from "./managed-process";

type Fixture = {
  cases: Array<{ name: string; ms: number; expected: string }>;
};

it("matches the shared managed-process elapsed-time fixture", () => {
  const fixture = JSON.parse(
    readFileSync("ui-contracts/agent/managed-process.cases.json", "utf8"),
  ) as Fixture;

  expect(fixture.cases).toHaveLength(7);
  for (const testCase of fixture.cases) {
    expect(formatElapsed(testCase.ms), testCase.name).toBe(testCase.expected);
  }
});
