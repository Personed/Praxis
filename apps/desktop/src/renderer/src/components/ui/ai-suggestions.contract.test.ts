import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { centreOutOrder } from "./ai-suggestions";

type Fixture = {
  version: number;
  cases: { name: string; input: { count: number }; expected: number[] }[];
};

describe("centre-out stagger shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/centre-out-order.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(centreOutOrder(testCase.input.count)).toEqual(testCase.expected);
    });
  }
});
