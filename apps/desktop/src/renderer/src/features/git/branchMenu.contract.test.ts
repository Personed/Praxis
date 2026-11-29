import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { branchMenuGroups, branchNameFromValue } from "./BranchSwitcher";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("branch menu shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/branch-menu.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      const actual =
        testCase.operation === "groups"
          ? branchMenuGroups(
              input.locals as Parameters<typeof branchMenuGroups>[0],
              input.remotes as Parameters<typeof branchMenuGroups>[1],
              (input.current ?? undefined) as string | undefined,
              (input.busy ?? undefined) as string | undefined,
            )
          : (branchNameFromValue(input.value as string) ?? null);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
