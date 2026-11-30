import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeDiffPath, targetForScope } from "./diffTargetModel";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};

describe("diff target shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/diff-target.cases.json"),
      "utf8",
    ),
  ) as Fixture;

  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "target") {
        expect(
          targetForScope(
            testCase.input.scope as Parameters<typeof targetForScope>[0],
            testCase.input.sessionId as string | undefined,
            testCase.input.commit as string | undefined,
            testCase.input.base as string | undefined,
          ) ?? null,
        ).toEqual(testCase.expected);
      } else {
        expect(normalizeDiffPath(testCase.input.path as string | undefined)).toBe(
          testCase.expected,
        );
      }
    });
  }
});
