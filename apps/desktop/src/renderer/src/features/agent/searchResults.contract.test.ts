import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type FileSearchResult,
  fileResultMeta,
  isSearchToolName,
  middleTruncatePath,
  parseFindOutput,
  parseGrepOutput,
  parseWebSearchOutput,
  searchQuery,
} from "./searchResults";

type SearchResultsFixture = {
  version: number;
  cases: {
    name: string;
    operation:
      | "parse-grep"
      | "parse-find"
      | "parse-web"
      | "middle-truncate"
      | "file-meta"
      | "search-query"
      | "is-search-tool";
    input: never;
    expected: unknown;
  }[];
};

describe("search results shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/search-results.cases.json"),
      "utf8",
    ),
  ) as SearchResultsFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "parse-grep") {
        const input = testCase.input as unknown as { output: string };
        expect(parseGrepOutput(input.output) ?? null).toEqual(testCase.expected);
      } else if (testCase.operation === "parse-find") {
        const input = testCase.input as unknown as { output: string };
        expect(parseFindOutput(input.output) ?? null).toEqual(testCase.expected);
      } else if (testCase.operation === "parse-web") {
        const input = testCase.input as unknown as { output: string };
        expect(parseWebSearchOutput(input.output) ?? null).toEqual(testCase.expected);
      } else if (testCase.operation === "middle-truncate") {
        const input = testCase.input as unknown as { path: string; max: number };
        expect(middleTruncatePath(input.path, input.max)).toBe(testCase.expected);
      } else if (testCase.operation === "file-meta") {
        const input = testCase.input as unknown as {
          result: FileSearchResult;
          locale?: string;
        };
        expect(fileResultMeta(input.result, input.locale)).toBe(testCase.expected);
      } else if (testCase.operation === "search-query") {
        const input = testCase.input as unknown as {
          name: string;
          args: unknown;
          locale?: string;
        };
        expect(searchQuery(input.name, input.args, input.locale)).toBe(testCase.expected);
      } else {
        const input = testCase.input as unknown as { name: string };
        expect(isSearchToolName(input.name)).toBe(testCase.expected);
      }
    });
  }
});
