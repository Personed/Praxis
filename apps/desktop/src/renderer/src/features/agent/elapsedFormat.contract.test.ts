import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatElapsed as formatStatusElapsed } from "../../components/ui/WorkStatusLine";
import { formatElapsed as formatRunElapsed } from "./ActivityGroup";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: never; expected: unknown }[];
};

describe("elapsed formatting shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/elapsed-format.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "run") {
        const input = testCase.input as unknown as { start: number; end: number };
        expect(formatRunElapsed(input.end, input.start)).toBe(testCase.expected);
      } else {
        const input = testCase.input as unknown as { seconds: number };
        expect(formatStatusElapsed(input.seconds)).toBe(testCase.expected);
      }
    });
  }
});
