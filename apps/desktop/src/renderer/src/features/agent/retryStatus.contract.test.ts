import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { retryStatusInfo, retryStatusWorkingSuffix } from "./retryStatusModel";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: string }[];
};

describe("retry status shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/retry-status.cases.json"),
      "utf8",
    ),
  ) as Fixture;

  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "retryStatusInfo") {
        expect(
          retryStatusInfo(
            testCase.input.nextAt as number,
            testCase.input.now as number,
            testCase.input.attempt as number,
            testCase.input.maxAttempts as number,
          ),
        ).toBe(testCase.expected);
      } else {
        expect(retryStatusWorkingSuffix(testCase.input.info as string)).toBe(testCase.expected);
      }
    });
  }
});
