import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changeBadge, isChangeScope, splitPath } from "./changeScopes";
import { buildChangeTree, flattenChangeTree } from "./fileTree";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("change tree shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/change-tree.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      let actual: unknown;
      switch (testCase.operation) {
        case "scope":
          actual = isChangeScope(input.value as string);
          break;
        case "badge":
          actual = changeBadge(input.change as Parameters<typeof changeBadge>[0]);
          break;
        case "split":
          actual = splitPath(input.path as string);
          break;
        case "tree":
          actual = buildChangeTree(input.changes as Parameters<typeof buildChangeTree>[0]);
          break;
        default:
          actual = flattenChangeTree(
            input.nodes as Parameters<typeof flattenChangeTree>[0],
            new Set(input.collapsed as string[]),
          );
      }
      expect(actual).toEqual(testCase.expected);
    });
  }
});
