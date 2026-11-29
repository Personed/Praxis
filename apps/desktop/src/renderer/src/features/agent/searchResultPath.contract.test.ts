import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveSearchResultTarget } from "./searchResultPath";

type SearchPathFixture = {
  version: number;
  cases: {
    name: string;
    operation: "resolve";
    input: never;
    expected: unknown;
  }[];
};

describe("search result path shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/search-result-path.cases.json"),
      "utf8",
    ),
  ) as SearchPathFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as unknown as {
        cwd: string | null;
        searchPath: string | null;
        resultPath: string;
      };
      expect(
        resolveSearchResultTarget({
          cwd: input.cwd ?? undefined,
          searchPath: input.searchPath ?? undefined,
          resultPath: input.resultPath,
        }),
      ).toEqual(testCase.expected);
    });
  }
});
